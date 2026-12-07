/**
 * Test fixture (not published): the 2h IDL the 2i one must stay a superset of (s11 layout tests).
 *
 * Anchor 0.29 IDL of `burnmint_token_pool 2.1.0` with pool groups (prototype fork, stage 2h groups 1-4 with the group 4 review fixes: EVM-parity policy types and transfer path, membership and fee custody, pool-data providers and 48-chain caps).
 *
 * From the pool-groups fork of smartcontractkit/chainlink-ccip-solana@7b2843b (branch solana-groups-2h),
 * contracts/target/idl/burnmint_token_pool.json (Devnet program
 * 22P6h4QV5wswBX63KCncFGctC9dyVRMjykBBDdhwXjg7; pass it as the pool program address).
 *
 * Converted from the `anchor build` IDL (Anchor spec 0.1.0) to the Anchor 0.29 format, with every
 * instruction and account discriminator checked against the IDL's; regenerate rather than edit.
 * Newtypes are inlined as their single field (identical Borsh layout). `GroupMember` and
 * `GroupRegistry` are not IDL accounts in the program and are decoded by hand. The `event_cpi`
 * instruction (the `emit_cpi!` self-CPI target, discriminator = Anchor's event tag) is left out:
 * clients never call it.
 */
export type BurnmintTokenPoolGroups = {
  version: '2.1.0'
  name: 'burnmint_token_pool'
  instructions: [
    {
      name: 'acceptGroupOwnership'
      docs: [
        'Accepts a pending group ownership transfer once the admin delay has passed. Roles and',
        'security state are kept.',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: []
    },
    {
      name: 'acceptListAdmin'
      docs: ['Accepts the admin role of an allowlist or blocklist (proposed admin).']
      accounts: [
        { name: 'list'; isMut: true; isSigner: false },
        {
          name: 'authority'
          isMut: false
          isSigner: true
          docs: [
            'The admin (transfer) or the proposed admin (accept), checked by the handler. For an',
            "allowlist, also its group's owner, who may always propose a new admin (review 2e S1).",
          ]
        },
        {
          name: 'group'
          isMut: false
          isSigner: false
          isOptional: true
          docs: ["The allowlist's group, when its owner transfers the admin role."]
        },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: []
    },
    {
      name: 'acceptOwnership'
      docs: [
        'Accepts a pending ownership transfer, making the caller the new pool owner.',
        'Shared function signature used by all CCIP token pool programs.',
      ]
      accounts: [
        { name: 'state'; isMut: true; isSigner: false },
        { name: 'mint'; isMut: false; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
      ]
      args: []
    },
    {
      name: 'activateGroupCcvsNow'
      docs: [
        'Emergency: activates a CCV set now (group owner). Unsynced lanes fail closed until synced.',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true; docs: ['Checked by the handler.'] },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'ActivateGroupCcvsNowParams' } }]
    },
    {
      name: 'addGroupChain'
      docs: ["Creates the group's record for a remote chain, following the group default."]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'groupChainPolicy'; isMut: true; isSigner: false },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'AddGroupChainParams' } }]
    },
    {
      name: 'appendRemotePoolAddresses'
      docs: [
        'Appends additional remote pool addresses to an existing ChainConfig.',
        'Reallocates the PDA to accommodate the extra entries.',
      ]
      accounts: [
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'chainConfig'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
      ]
      args: [
        { name: 'remoteChainSelector'; type: 'u64' },
        { name: 'mint'; type: 'publicKey' },
        { name: 'addresses'; type: { vec: { defined: 'RemoteAddress' } } },
      ]
    },
    {
      name: 'applyListUpdates'
      docs: [
        'Adds and removes entries of an allowlist or a blocklist (its admin; entry PDAs as',
        'remaining accounts).',
      ]
      accounts: [
        { name: 'list'; isMut: true; isSigner: false },
        {
          name: 'admin'
          isMut: true
          isSigner: true
          docs: ["The list's admin; pays for new entries, receives their rent back."]
        },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'ApplyListUpdatesParams' } }]
    },
    {
      name: 'assignLanePolicies'
      docs: [
        'Assigns per-class sources (inline, group default, named policy) to linked lanes (batched).',
        'A lane moving RATE_LIMIT from inline to a record gets its governed FTF override, created',
        '(rent paid by the signer, donated as for `init_lane_ftf_buckets`: it then goes with the',
        "lane to the token owner or the member's rent receiver) or governed, and every bucket starts",
        "empty. A FEE or DestOverhead part moving to inline must be within the group's fee bounds.",
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupChainPolicy'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'AssignLanePoliciesParams' } }]
    },
    {
      name: 'bindGroupMember'
      docs: [
        'Increment 2h group 3 (G6): binds a member in its `State` tail and counts its hand-linked',
        'lanes (remaining accounts). The token owner, `CONFIG` or `TOKEN_MANAGER`; re-callable.',
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupMember'; isMut: false; isSigner: false },
        { name: 'state'; isMut: true; isSigner: false },
        { name: 'groupRegistry'; isMut: true; isSigner: false },
        {
          name: 'authority'
          isMut: true
          isSigner: true
          docs: [
            'The token owner (`State.config.owner`), `CONFIG` or `TOKEN_MANAGER` (checked by the',
            'handler). Pays the rent of a new tail.',
          ]
        },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: []
    },
    {
      name: 'cancelGroupOwnershipTransfer'
      docs: [
        'Cancels a pending group ownership transfer or renounce (OpenZeppelin',
        '`cancelDefaultAdminTransfer`). Owner only.',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: []
    },
    {
      name: 'changeGroupAdminDelay'
      docs: [
        'Schedules an admin delay change (OpenZeppelin `changeDefaultAdminDelay`), or rolls a pending',
        'one back with `None` (`rollbackDefaultAdminDelay`). Owner only.',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'newDelay'; type: { option: 'u64' } }]
    },
    {
      name: 'clearRecordLegacyPools'
      docs: [
        "Clears the legacy flags a record's remote pools still carry from 2g, after the group's",
        'cutover. `CONFIG`, `POLICY` or `REMOTE_POOL`.',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true; docs: ['Checked by the handler.'] },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'ClearRecordLegacyPoolsParams' } }]
    },
    {
      name: 'closeGroupLanes'
      docs: [
        'Closes group-driven lanes the group no longer enables (permissionless), or any of them by',
        'their token owner (batched).',
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupChainPolicy'; isMut: true; isSigner: false },
        {
          name: 'groupRegistry'
          isMut: false
          isSigner: false
          docs: ['`set_group_chain_lanes` for the next member index.']
        },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [
        { name: 'remoteChainSelector'; type: 'u64' },
        { name: 'params'; type: { defined: 'CloseGroupLanesParams' } },
      ]
    },
    {
      name: 'closeGroupMembers'
      docs: [
        'Closes memberships without group-driven lanes (batched; the token owner, or the group).',
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        {
          name: 'groupRegistry'
          isMut: true
          isSigner: false
          docs: ['join. Loaded and checked by the handlers.']
        },
        {
          name: 'groupApprover'
          isMut: false
          isSigner: true
          isOptional: true
          docs: [
            '`join_group` only: a `CONFIG` or `TOKEN_MANAGER` holder (EVM token registration), required',
            'unless the group has open membership.',
          ]
        },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: []
    },
    {
      name: 'closePolicy'
      docs: ['Closes a named policy with no chain records left.']
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'policy'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        {
          name: 'rentReceiver'
          isMut: true
          isSigner: false
          docs: [
            "The group owner receives the closed account's rent, whoever closes it (review 2d N8); the",
            'closing signer once the owner has renounced (2g B6).',
          ]
        },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'PolicyIdParams' } }]
    },
    {
      name: 'closePolicyChainRecord'
      docs: ['Closes a named policy chain record no lane references.']
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'policy'; isMut: true; isSigner: false },
        { name: 'policyChainRecord'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        {
          name: 'rentReceiver'
          isMut: true
          isSigner: false
          docs: [
            "The group owner receives the closed account's rent, whoever closes it (review 2d N8); the",
            'closing signer once the owner has renounced (2g B6).',
          ]
        },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'PolicyChainParams' } }]
    },
    {
      name: 'configureAllowList'
      docs: [
        'Adds addresses to the allow-list and/or enables the allow-list check.',
        'When enabled, only listed addresses may send tokens through the pool.',
      ]
      accounts: [
        { name: 'state'; isMut: true; isSigner: false },
        { name: 'mint'; isMut: false; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'add'; type: { vec: 'publicKey' } }, { name: 'enabled'; type: 'bool' }]
    },
    {
      name: 'createAllowlist'
      docs: [
        'Creates a sender allowlist of the group for the send hook (owner or security admin);',
        '`enabled` is fixed for its life.',
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'allowlist'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'CreateAllowlistParams' } }]
    },
    {
      name: 'createBlocklist'
      docs: ['Creates a shared blocklist with its own admin (anyone pays).']
      accounts: [
        { name: 'blocklist'; isMut: true; isSigner: false },
        { name: 'creator'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'CreateBlocklistParams' } }]
    },
    {
      name: 'createGroup'
      docs: [
        'Creates a token group at `[GROUP_SEED, group_id]`, owned by the signer. Lanes (mint × chain)',
        'of any pool of this program can then link to it and read connection, fee and rate-limit',
        'policies from it instead of their own fields.',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'CreateGroupParams' } }]
    },
    {
      name: 'createPolicy'
      docs: [
        'Creates a named policy of the group carrying the given classes (owner or policy admin).',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'policy'; isMut: true; isSigner: false },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'CreatePolicyParams' } }]
    },
    {
      name: 'deleteChainConfig'
      docs: [
        'Closes and reclaims rent from a ChainConfig PDA.',
        'After this call no cross-chain messages can be sent to or from that chain.',
      ]
      accounts: [
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'chainConfig'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
      ]
      args: [{ name: 'remoteChainSelector'; type: 'u64' }, { name: 'mint'; type: 'publicKey' }]
    },
    {
      name: 'deleteChainConfigOverride'
      docs: ['Closes and reclaims rent from a ChainConfigOverride PDA.']
      accounts: [
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'chainConfigOverride'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'DeleteChainConfigOverrideParams' } }]
    },
    {
      name: 'deriveAccountsLockOrBurnTokens'
      docs: [
        'Called by the router via CPI during `DeriveAccountsCcipSend` to discover',
        'any extra accounts needed for the onramp token transfer.',
        'Burnmint pools have no additional account requirements beyond the',
        'standard token lookup table, so this returns an empty set.',
      ]
      accounts: []
      args: [
        { name: 'stage'; type: 'string' },
        { name: 'LockOrBurn'; type: { defined: 'LockOrBurnInV1' } },
      ]
      returns: { defined: 'DeriveAccountsResponse' }
    },
    {
      name: 'deriveAccountsReleaseOrMintTokens'
      docs: [
        'Called by the offramp via CPI during `DeriveAccountsExecute` to discover',
        'any extra accounts needed for the offramp token transfer.',
        'Burnmint pools have no additional account requirements beyond the',
        'standard token lookup table, so this returns an empty set.',
      ]
      accounts: []
      args: [
        { name: 'stage'; type: 'string' },
        { name: 'ReleaseOrMint'; type: { defined: 'ReleaseOrMintInV1' } },
      ]
      returns: { defined: 'DeriveAccountsResponse' }
    },
    {
      name: 'detachMemberLanes'
      docs: [
        'Increment 2h group 3 (G11): `CONFIG`, `TOKEN_MANAGER` or `CONNECTION` closes hand-linked',
        'lanes of the group on one chain.',
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupChainPolicy'; isMut: true; isSigner: false },
        {
          name: 'authority'
          isMut: false
          isSigner: true
          docs: ['`CONFIG`, `TOKEN_MANAGER` or `CONNECTION` (checked by the handler).']
        },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [
        { name: 'remoteChainSelector'; type: 'u64' },
        { name: 'params'; type: { defined: 'DetachMemberLanesParams' } },
      ]
    },
    {
      name: 'editChainConfigV2'
      accounts: [
        { name: 'state'; isMut: false; isSigner: false },
        {
          name: 'chainConfigV2'
          isMut: true
          isSigner: false
          docs: [
            'Resized by the handler rather than by a `realloc` constraint: a lane linked to a group has a',
            'tail after this body, which the handler keeps (see `LaneConfigV2::store`).',
          ]
        },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetChainConfigV2Params' } }]
    },
    {
      name: 'editChainRemoteConfig'
      docs: [
        'Overwrites the remote config (token address and pool addresses) for an',
        'existing ChainConfig. Reallocates the PDA if the new config is larger.',
      ]
      accounts: [
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'chainConfig'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
      ]
      args: [
        { name: 'remoteChainSelector'; type: 'u64' },
        { name: 'mint'; type: 'publicKey' },
        { name: 'cfg'; type: { defined: 'RemoteConfig' } },
      ]
    },
    {
      name: 'editPolicyChainRecord'
      docs: [
        "Sets one class of a named policy chain record (the class's admin; FEE by the fee admin).",
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'policy'; isMut: false; isSigner: false },
        { name: 'policyChainRecord'; isMut: true; isSigner: false },
        {
          name: 'authority'
          isMut: false
          isSigner: true
          docs: [
            '`CONFIG`, `POLICY`, or the type roles of the fields the write changes (checked by the',
            'handler).',
          ]
        },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'EditPolicyChainRecordParams' } }]
    },
    {
      name: 'getPoolFee'
      docs: ['Returns the fee receipt for a token transfer.']
      accounts: [
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'chainConfig'; isMut: false; isSigner: false },
        {
          name: 'chainConfigV2'
          isMut: false
          isSigner: false
          docs: ['May or may not be initialized']
        },
      ]
      args: [{ name: 'getFeeIn'; type: { defined: 'GetFeeParams' } }]
      returns: { defined: 'GetFeeResult' }
    },
    {
      name: 'getRequiredCcvs'
      docs: [
        'This implementation returns base CCVs for all transfers, and includes additional CCVs when the transfer amount is above the configured threshold.',
      ]
      accounts: [
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'chainConfig'; isMut: false; isSigner: false },
        {
          name: 'chainConfigV2'
          isMut: false
          isSigner: false
          docs: ['When initialized (owner == this program)']
        },
      ]
      args: [{ name: 'getRequiredCcvsIn'; type: { defined: 'GetRequiredCCVsIn' } }]
      returns: { defined: 'GetRequiredCCVsOut' }
    },
    {
      name: 'grantRole'
      docs: [
        'Grants a group role (EVM `PoolConfigManager` role names). Owner (`DEFAULT_ADMIN_ROLE`) only.',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'GroupRoleParams' } }]
    },
    {
      name: 'inheritGroupDefault'
      docs: ['Makes one chain record follow the group default again for one class.']
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupChainPolicy'; isMut: true; isSigner: false },
        {
          name: 'authority'
          isMut: false
          isSigner: true
          docs: [
            'Following the default again moves every field of the type: `CONFIG`, `POLICY`, or the',
            "type's role.",
          ]
        },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'InheritGroupDefaultParams' } }]
    },
    {
      name: 'initChainConfigOverride'
      docs: [
        'Initializes a ChainConfigOverride PDA for the given remote chain and override type.',
        'Used to set separate rate limit buckets (e.g. for faster-than-finality transfers).',
      ]
      accounts: [
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'chainConfigOverride'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'InitChainConfigOverrideParams' } }]
    },
    {
      name: 'initChainConfigV2'
      accounts: [
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'chainConfigV2'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        {
          name: 'mint'
          isMut: false
          isSigner: false
          docs: [
            "The token this pool wraps. Needed to create the fee vault ATA the lane's in-token BPS fee",
            'accrues into.',
          ]
        },
        { name: 'feeVault'; isMut: false; isSigner: false },
        {
          name: 'feeVaultTokenAccount'
          isMut: true
          isSigner: false
          docs: [
            "The fee vault's ATA for the pool's own mint, where `lock_or_burn_tokens_v2` accrues the",
            'in-token BPS fee. Created here so that configuring a',
            'lane and being able to collect (and withdraw) its BPS fee are the same operation.',
          ]
        },
        { name: 'tokenProgram'; isMut: false; isSigner: false },
        { name: 'associatedTokenProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetChainConfigV2Params' } }]
    },
    {
      name: 'initChainRemoteConfig'
      docs: [
        'Initializes a ChainConfig PDA for the given remote chain.',
        'Must be called before any cross-chain messages can be sent to or from',
        'that chain. Remote pool addresses are added separately via',
        'append_remote_pool_addresses.',
      ]
      accounts: [
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'chainConfig'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
      ]
      args: [
        { name: 'remoteChainSelector'; type: 'u64' },
        { name: 'mint'; type: 'publicKey' },
        { name: 'cfg'; type: { defined: 'RemoteConfig' } },
      ]
    },
    {
      name: 'initGlobalConfig'
      docs: [
        'Initializes the program-level PoolConfig PDA.',
        "Must be called once by the program's upgrade authority before any",
        'token pool can be created.',
      ]
      accounts: [
        { name: 'config'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
        { name: 'programData'; isMut: false; isSigner: false },
      ]
      args: [
        { name: 'routerAddress'; type: 'publicKey' },
        { name: 'rmnAddress'; type: 'publicKey' },
      ]
    },
    {
      name: 'initGroupLanes'
      docs: ['Creates new lanes of one chain directly in a group (batched).']
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupChainPolicy'; isMut: true; isSigner: false },
        {
          name: 'groupApprover'
          isMut: false
          isSigner: true
          isOptional: true
          docs: [
            'A `CONFIG` or `TOKEN_MANAGER` holder approving the lanes (EVM token registration),',
            'required unless the group has open membership.',
          ]
        },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'InitGroupLanesParams' } }]
    },
    {
      name: 'initLaneFtfBuckets'
      docs: [
        'Gives linked lanes whose RATE_LIMIT comes from a record their group-governed FTF override,',
        'created empty when missing (G1 repair; batched, permissionless, the payer pays the rent).',
        'A standard override already there is governed and emptied; a governed one is skipped.',
        'Upgrade runbook: run it, then `reset_lane_buckets`, for every such lane before',
        '`migrate_lanes` or the cutover (a revision-1 lane without the override refuses FTF',
        'transfers under an enabled record FTF limit, `FtfRateLimitBucketMissing`).',
        'Rent: the payer donates it. The override belongs to the lane, not to the payer: it stays',
        "with the token owner after an unlink, and `close_group_lanes` refunds a group-driven lane's",
        "override to the member's rent receiver (only an override `materialize_group_lanes` created",
        "is refunded to the lane's payer).",
      ]
      accounts: [
        { name: 'payer'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'remoteChainSelector'; type: 'u64' }]
    },
    {
      name: 'initPolicyChainRecord'
      docs: [
        "Creates a named policy's record for a chain of the group (a copy of the policy default).",
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'policy'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'policyChainRecord'; isMut: true; isSigner: false },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'PolicyChainParams' } }]
    },
    {
      name: 'initialize'
      docs: [
        'Creates a new per-mint State PDA for the given mint.',
        'The upgrade authority (or a mint authority when self-serve is enabled)',
        'becomes the pool owner.',
      ]
      accounts: [
        { name: 'state'; isMut: true; isSigner: false },
        { name: 'mint'; isMut: false; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
        { name: 'programData'; isMut: false; isSigner: false },
        { name: 'config'; isMut: false; isSigner: false },
      ]
      args: []
    },
    {
      name: 'initializeByMultisig'
      docs: [
        'Creates a new per-mint State PDA for the given mint via a mint authority multisig signer.',
        'Self-serve must be enabled. Only 1-of-N multisigs are supported.',
      ]
      accounts: [
        { name: 'state'; isMut: true; isSigner: false },
        { name: 'mint'; isMut: false; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
        { name: 'programData'; isMut: false; isSigner: false },
        { name: 'config'; isMut: false; isSigner: false },
        {
          name: 'mintAuthorityMultisig'
          isMut: false
          isSigner: false
          docs: ['Only 1-of-N SPL Token multisigs are supported here.']
        },
      ]
      args: []
    },
    {
      name: 'joinGroup'
      docs: [
        'Tokens join a group once (batched; pool owner, plus the group owner unless open), with the',
        'remote tokens their group-driven lanes are created with.',
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        {
          name: 'groupRegistry'
          isMut: true
          isSigner: false
          docs: ['join. Loaded and checked by the handlers.']
        },
        {
          name: 'groupApprover'
          isMut: false
          isSigner: true
          isOptional: true
          docs: [
            '`join_group` only: a `CONFIG` or `TOKEN_MANAGER` holder (EVM token registration), required',
            'unless the group has open membership.',
          ]
        },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'JoinGroupParams' } }]
    },
    {
      name: 'linkLanes'
      docs: ['Links existing lanes of one chain to a group in place (batched).']
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupChainPolicy'; isMut: true; isSigner: false },
        {
          name: 'groupApprover'
          isMut: false
          isSigner: true
          isOptional: true
          docs: [
            'A `CONFIG` or `TOKEN_MANAGER` holder approving the lanes (EVM token registration),',
            'required unless the group has open membership.',
          ]
        },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'LinkLanesParams' } }]
    },
    {
      name: 'lockOrBurnTokens'
      docs: [
        "Burns tokens from the sender's account as part of an outbound",
        'cross-chain transfer. Called by the router via CPI after the onramp',
        'has validated the message.',
      ]
      accounts: [
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'tokenProgram'; isMut: false; isSigner: false },
        { name: 'mint'; isMut: true; isSigner: false },
        { name: 'poolSigner'; isMut: false; isSigner: false },
        { name: 'poolTokenAccount'; isMut: true; isSigner: false },
        { name: 'rmnRemote'; isMut: false; isSigner: false },
        { name: 'rmnRemoteCurses'; isMut: false; isSigner: false },
        { name: 'rmnRemoteConfig'; isMut: false; isSigner: false },
        { name: 'chainConfig'; isMut: true; isSigner: false },
      ]
      args: [{ name: 'lockOrBurn'; type: { defined: 'LockOrBurnInV1' } }]
      returns: { defined: 'LockOrBurnOutV1' }
    },
    {
      name: 'lockOrBurnTokensV2'
      docs: ['Burns tokens from the pool as part of an outbound cross-chain transfer (V2).']
      accounts: [
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'tokenProgram'; isMut: false; isSigner: false },
        { name: 'mint'; isMut: true; isSigner: false },
        { name: 'poolSigner'; isMut: false; isSigner: false },
        { name: 'poolTokenAccount'; isMut: true; isSigner: false },
        { name: 'chainConfig'; isMut: true; isSigner: false },
        {
          name: 'chainConfigV2'
          isMut: false
          isSigner: false
          docs: ['May or may not be initialized']
        },
        {
          name: 'chainConfigOverride'
          isMut: true
          isSigner: false
          docs: [
            'When initialized (owner == this program), its rate limit buckets',
            'override the default ones for faster-than-finality transfers.',
          ]
        },
        {
          name: 'feeVaultTokenAccount'
          isMut: true
          isSigner: false
          docs: [
            'token-pool receipt fees into. In-token BPS fees accrue here until the owner withdraws them',
            'with `withdraw_fee_tokens`. The vault PDA is derived inline rather than passed in: it holds',
            'no data and never signs here, and every account this instruction takes costs 32 bytes of a',
            '`ccip_send` transaction that is already close to the size limit.',
          ]
        },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'lockOrBurn'; type: { defined: 'LockOrBurnInV2' } }]
      returns: { defined: 'LockOrBurnOutV2' }
    },
    {
      name: 'materializeGroupLanes'
      docs: [
        'Creates the group-driven lanes the group enables (batched, permissionless). Remaining',
        "accounts per lane: `GroupMember`, the mint's pool `State` (read only), `ChainConfig`,",
        '`ChainConfigV2`.',
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupChainPolicy'; isMut: true; isSigner: false },
        {
          name: 'groupRegistry'
          isMut: false
          isSigner: false
          docs: ['`set_group_chain_lanes` for the next member index.']
        },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'remoteChainSelector'; type: 'u64' }]
    },
    {
      name: 'migrateGroup'
      docs: [
        'Migrates a 2a-2f group to the 2g role table in place (permissionless; the payer pays the',
        "role table's rent).",
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false; docs: ['handler.'] },
        { name: 'payer'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: []
    },
    {
      name: 'migrateLanes'
      docs: [
        'Converts linked lanes of one chain to the 2h lane format (tail revision 1), keeping every',
        'receive outcome and the send format (§3.5; a lane on a record with no pools is refused).',
        'Permissionless; the payer pays the growth.',
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupChainPolicy'; isMut: true; isSigner: false },
        { name: 'payer'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'MigrateLanesParams' } }]
    },
    {
      name: 'migrateRecords'
      docs: [
        "Migrates the group's chain records, or a named policy and its chain records, to the 2h",
        'format (version 2) in place. Permissionless; writers refuse version-1 records.',
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'MigrateRecordsParams' } }]
    },
    {
      name: 'nestedResolveAccountsStart'
      docs: [
        'Resolves the accounts needed for V2 lock_or_burn or release_or_mint',
        'instructions based on the instruction discriminator.',
      ]
      accounts: [{ name: 'state'; isMut: false; isSigner: false }]
      args: [{ name: 'params'; type: { defined: 'NestedResolveAccountsParams' } }]
      returns: { defined: 'NestedResolveAccountsResponse' }
    },
    {
      name: 'observeChainConfig'
      docs: [
        "Returns a pool's configuration for a single remote chain, for observability consumers.",
        'Rate limiter buckets are reported as of now, i.e. including the refill accrued since the',
        'last transfer.',
        '',
        'Permissionless and read-only: meant to be executed through `simulateTransaction`. Fails if',
        'the lane has no chain config, which callers can read as "not configured".',
      ]
      accounts: [{ name: 'chainConfig'; isMut: false; isSigner: false }]
      args: [{ name: 'remoteChainSelector'; type: 'u64' }, { name: 'mint'; type: 'publicKey' }]
      returns: { defined: 'PoolChainConfigObservation' }
    },
    {
      name: 'observeChainConfigOverride'
      docs: [
        "Returns a pool's rate limit override for a single remote chain and override type, for",
        'observability consumers. Rate limiter buckets are reported as of now, i.e. including the',
        'refill accrued since the last transfer.',
        '',
        'Permissionless and read-only: meant to be executed through `simulateTransaction`. Fails if',
        'the lane has no override of that type, which callers can read as "not overridden".',
      ]
      accounts: [{ name: 'chainConfigOverride'; isMut: false; isSigner: false }]
      args: [
        { name: 'remoteChainSelector'; type: 'u64' },
        { name: 'mint'; type: 'publicKey' },
        { name: 'overrideType'; type: { defined: 'PoolChainConfigOverrideType' } },
      ]
      returns: { defined: 'PoolChainConfigOverrideObservation' }
    },
    {
      name: 'observeChainConfigV2'
      docs: [
        "Returns a pool's CCIP 2.0 CCV configuration for a single remote chain, for observability",
        'consumers.',
        '',
        'Permissionless and read-only: meant to be executed through `simulateTransaction`. Fails if',
        'the lane has no CCV config, which callers can read as "not configured".',
      ]
      accounts: [{ name: 'chainConfigV2'; isMut: false; isSigner: false }]
      args: [{ name: 'remoteChainSelector'; type: 'u64' }, { name: 'mint'; type: 'publicKey' }]
      returns: { defined: 'PoolChainConfigV2Observation' }
    },
    {
      name: 'observeGroup'
      docs: ["Returns a group's root (owner, roles, settings, chains). Read-only."]
      accounts: [{ name: 'group'; isMut: false; isSigner: false }]
      args: []
      returns: { defined: 'GroupObservation' }
    },
    {
      name: 'observeGroupChainPolicy'
      docs: ['Returns a group chain record. Read-only.']
      accounts: [{ name: 'groupChainPolicy'; isMut: false; isSigner: false }]
      args: []
      returns: { defined: 'GroupChainPolicyObservation' }
    },
    {
      name: 'observeGroupRole'
      docs: ['Returns the holders of one group role. Read-only.']
      accounts: [{ name: 'group'; isMut: false; isSigner: false }]
      args: [{ name: 'params'; type: { defined: 'ObserveGroupRoleParams' } }]
      returns: { vec: 'publicKey' }
    },
    {
      name: 'observeHooks'
      docs: [
        "Returns a security section's hooks, its lists' admins and the group's hook authority",
        "(a `Group`, `Policy` or chain record, or a lane's `ChainConfigV2` for its inline hooks; the",
        'lists as optional remaining accounts). Read-only.',
      ]
      accounts: [
        {
          name: 'record'
          isMut: false
          isSigner: false
          docs: [
            "lane's `ChainConfigV2` (its inline SECURITY hooks, G3), told apart by its discriminator.",
          ]
        },
      ]
      args: []
      returns: { defined: 'HookObservation' }
    },
    {
      name: 'observeLaneGroup'
      docs: [
        "Returns a lane's effective group configuration (the group chain record as remaining account",
        'when linked, then its named policy records): sources per type, trust, legacy flags, inline',
        'hooks, the token pause, the decimals binding and the cutover. Read-only.',
      ]
      accounts: [
        { name: 'chainConfig'; isMut: false; isSigner: false },
        { name: 'chainConfigV2'; isMut: false; isSigner: false },
        { name: 'chainConfigOverride'; isMut: false; isSigner: false },
        {
          name: 'state'
          isMut: false
          isSigner: false
          docs: ["The mint's pool `State`: its decimals and its token pause tail (G9)."]
        },
      ]
      args: [{ name: 'params'; type: { defined: 'ObserveLaneGroupParams' } }]
      returns: { defined: 'LaneGroupObservation' }
    },
    {
      name: 'observeState'
      docs: [
        "Returns a pool's per-mint configuration, for observability consumers.",
        '',
        'Permissionless and read-only: meant to be executed through `simulateTransaction`. The',
        'allow list is reported as a count only.',
      ]
      accounts: [{ name: 'state'; isMut: false; isSigner: false }]
      args: [{ name: 'mint'; type: 'publicKey' }]
      returns: { defined: 'PoolStateObservation' }
    },
    {
      name: 'releaseOrMintTokens'
      docs: [
        "Mints tokens to the receiver's account as part of an inbound",
        'cross-chain transfer. Called by the offramp via CPI after the',
        'message has been verified and committed.',
      ]
      accounts: [
        { name: 'authority'; isMut: false; isSigner: true },
        {
          name: 'offrampProgram'
          isMut: false
          isSigner: false
          docs: [
            'CHECK offramp program: exists only to derive the allowed offramp PDA',
            'and the authority PDA.',
          ]
        },
        {
          name: 'allowedOfframp'
          isMut: false
          isSigner: false
          docs: [
            'CHECK PDA of the router program verifying the signer is an allowed offramp.',
            "If PDA does not exist, the router doesn't allow this offramp",
          ]
        },
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'tokenProgram'; isMut: false; isSigner: false },
        { name: 'mint'; isMut: true; isSigner: false },
        { name: 'poolSigner'; isMut: false; isSigner: false },
        { name: 'poolTokenAccount'; isMut: true; isSigner: false },
        { name: 'chainConfig'; isMut: true; isSigner: false },
        { name: 'rmnRemote'; isMut: false; isSigner: false },
        { name: 'rmnRemoteCurses'; isMut: false; isSigner: false },
        { name: 'rmnRemoteConfig'; isMut: false; isSigner: false },
        { name: 'receiverTokenAccount'; isMut: true; isSigner: false },
      ]
      args: [{ name: 'releaseOrMint'; type: { defined: 'ReleaseOrMintInV1' } }]
      returns: { defined: 'ReleaseOrMintOutV1' }
    },
    {
      name: 'releaseOrMintTokensV2'
      docs: ['Mints tokens to the receiver as part of an inbound cross-chain transfer (V2).']
      accounts: [
        { name: 'authority'; isMut: false; isSigner: true },
        {
          name: 'offrampProgram'
          isMut: false
          isSigner: false
          docs: [
            'CHECK offramp program: exists only to derive the allowed offramp PDA',
            'and the authority PDA.',
          ]
        },
        {
          name: 'allowedOfframp'
          isMut: false
          isSigner: false
          docs: [
            'CHECK PDA of the router program verifying the signer is an allowed offramp.',
            "If PDA does not exist, the router doesn't allow this offramp",
          ]
        },
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'tokenProgram'; isMut: false; isSigner: false },
        { name: 'mint'; isMut: true; isSigner: false },
        { name: 'poolSigner'; isMut: false; isSigner: false },
        { name: 'poolTokenAccount'; isMut: true; isSigner: false },
        { name: 'chainConfig'; isMut: true; isSigner: false },
        {
          name: 'chainConfigOverride'
          isMut: true
          isSigner: false
          docs: [
            'When initialized (owner == this program), its rate limit buckets',
            'override the default ones for faster-than-finality transfers.',
          ]
        },
        { name: 'receiverTokenAccount'; isMut: true; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'releaseOrMint'; type: { defined: 'ReleaseOrMintInV2' } }]
      returns: { defined: 'ReleaseOrMintOutV2' }
    },
    {
      name: 'removeFromAllowList'
      docs: ['Removes addresses from the allow-list.']
      accounts: [
        { name: 'state'; isMut: true; isSigner: false },
        { name: 'mint'; isMut: false; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'remove'; type: { vec: 'publicKey' } }]
    },
    {
      name: 'removeGroupChain'
      docs: ['Closes a group chain record that no lane uses.']
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'groupChainPolicy'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        {
          name: 'rentReceiver'
          isMut: true
          isSigner: false
          docs: [
            "The group owner receives the closed account's rent, whoever closes it (review 2d N8); the",
            'closing signer once the owner has renounced (2g B6).',
          ]
        },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'RemoveGroupChainParams' } }]
    },
    {
      name: 'renounceGroupOwnership'
      docs: [
        'Completes a renounce scheduled by `transfer_group_ownership(Pubkey::default())`, after the',
        'admin delay (OpenZeppelin `renounceRole(DEFAULT_ADMIN_ROLE)`). Owner only.',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: []
    },
    {
      name: 'renounceRole'
      docs: ['Gives up a group role the signer holds.']
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true; docs: ['Checked by the handler.'] },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'RenounceGroupRoleParams' } }]
    },
    {
      name: 'resetLaneBuckets'
      docs: ["Refills member lanes' buckets to the group's capacities (batched)."]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupChainPolicy'; isMut: false; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'ResetLaneBucketsParams' } }]
    },
    {
      name: 'resetPolicySecurity'
      docs: [
        "After an ownership change, resets a named policy's SECURITY (owner only; the `Policy` and all",
        'its records as remaining accounts).',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true; docs: ['Checked by the handler.'] },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'ResetPolicySecurityParams' } }]
    },
    {
      name: 'revokeRole'
      docs: ['Revokes a group role. Owner only.']
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'GroupRoleParams' } }]
    },
    {
      name: 'scheduleGroupCcvs'
      docs: [
        'Schedules a CCV set on the group default or one chain record (security admin; at least',
        '`min_ccv_activation_delay` ahead). Non-empty lists keep INCLUDE_DEFAULT_CCVS unless the',
        'owner allowed dropping the defaults.',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true; docs: ['Checked by the handler.'] },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'ScheduleGroupCcvsParams' } }]
    },
    {
      name: 'setAllowDroppingDefaultCcvs'
      docs: ["Lets a security record's CCV lists leave out the lane defaults (group owner)."]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true; docs: ['Checked by the handler.'] },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetAllowDroppingDefaultCcvsParams' } }]
    },
    {
      name: 'setChainConfigOverrideRateLimit'
      docs: [
        'Updates the rate limits on a ChainConfigOverride PDA.',
        'Callable by the pool owner or the rate-limit admin.',
      ]
      accounts: [
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'chainConfigOverride'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetChainConfigOverrideRateLimitParams' } }]
    },
    {
      name: 'setChainRateLimit'
      docs: [
        'Updates the inbound and outbound rate limits for a specific remote chain.',
        'Callable by either the pool owner or the rate-limit admin.',
      ]
      accounts: [
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'chainConfig'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
      ]
      args: [
        { name: 'remoteChainSelector'; type: 'u64' },
        { name: 'mint'; type: 'publicKey' },
        { name: 'inbound'; type: { defined: 'RateLimitConfig' } },
        { name: 'outbound'; type: { defined: 'RateLimitConfig' } },
      ]
    },
    {
      name: 'setGroupChainLanes'
      docs: ["Enables a chain's group-driven lanes for every member or a subset, in one write."]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupChainPolicy'; isMut: true; isSigner: false },
        {
          name: 'groupRegistry'
          isMut: false
          isSigner: false
          docs: ['`set_group_chain_lanes` for the next member index.']
        },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [
        { name: 'remoteChainSelector'; type: 'u64' },
        { name: 'params'; type: { defined: 'SetGroupChainLanesParams' } },
      ]
    },
    {
      name: 'setGroupChainPause'
      docs: ['Pauses or unpauses, per direction, every member lane of the group on one chain.']
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        {
          name: 'groupChainPolicy'
          isMut: true
          isSigner: false
          docs: ['Version 1 or 2: only the pause flags are written (N2).']
        },
        {
          name: 'authority'
          isMut: false
          isSigner: true
          docs: [
            'The owner or `PAUSER` sets, the owner or `UNPAUSER` clears: checked by the handler.',
          ]
        },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetGroupChainPauseParams' } }]
    },
    {
      name: 'setGroupChainPolicy'
      docs: ['Sets one policy class of one chain record explicitly.']
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupChainPolicy'; isMut: true; isSigner: false },
        {
          name: 'authority'
          isMut: false
          isSigner: true
          docs: [
            '`CONFIG`, `POLICY`, or the type roles of the fields the write changes (checked by the',
            'handler against the record).',
          ]
        },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetGroupChainPolicyParams' } }]
    },
    {
      name: 'setGroupDefault'
      docs: [
        'Sets one class of the group default and writes it into every chain record that follows the',
        'default (all chain records as remaining accounts).',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true; docs: ['Checked by the handler.'] },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetGroupDefaultParams' } }]
    },
    {
      name: 'setGroupFeeRecipient'
      docs: [
        "Sets the group fee recipient (a leaving member's fee vault balance goes to it).",
        '`FEE_COLLECTOR` only.',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true; docs: ['Checked by the handler.'] },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'feeRecipient'; type: 'publicKey' }]
    },
    {
      name: 'setGroupFeeTokens'
      docs: [
        "Increment 2h group 3 (G6): the group's fee tokens, swept at every leave besides the mint",
        '(`FEE_COLLECTOR`, at most 4 safe mints, passed as remaining accounts in list order).',
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupRegistry'; isMut: true; isSigner: false },
        {
          name: 'authority'
          isMut: true
          isSigner: true
          docs: ["`FEE_COLLECTOR` (checked by the handler); pays the registry's growth."]
        },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'feeTokens'; type: { vec: 'publicKey' } }]
    },
    {
      name: 'setGroupPause'
      docs: [
        'Pauses or unpauses every member lane of the group (all chain records as remaining accounts).',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetGroupPauseParams' } }]
    },
    {
      name: 'setGroupSettings'
      docs: [
        "Updates open membership and lowers the group's maximum BPS fee (all chain records as",
        'remaining accounts when lowering). Owner only.',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetGroupSettingsParams' } }]
    },
    {
      name: 'setHookConfig'
      docs: ["Sets a security section's allowlist and blocklist hooks."]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        {
          name: 'authority'
          isMut: false
          isSigner: true
          docs: [
            '`CONFIG`, `POLICY` or `SECURITY`; or the owner, for the blocklist only (checked by the',
            'handler).',
          ]
        },
        { name: 'allowlist'; isMut: false; isSigner: false; isOptional: true },
        { name: 'blocklist'; isMut: false; isSigner: false; isOptional: true },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetHookConfigParams' } }]
    },
    {
      name: 'setLanePause'
      docs: [
        'Pauses or unpauses, per direction, lanes of one mint (their `ChainConfigV2` accounts as',
        'remaining accounts).',
      ]
      accounts: [
        {
          name: 'state'
          isMut: false
          isSigner: false
          docs: [
            '`State` keeps no bump, so its address is bound through its mint: only `initialize` creates',
            '`State` accounts, at `[POOL_STATE_SEED, mint]`.',
          ]
        },
        { name: 'group'; isMut: false; isSigner: false },
        {
          name: 'authority'
          isMut: true
          isSigner: true
          docs: [
            'Setting a flag needs the group owner or `PAUSER`, clearing one the group owner or',
            "`UNPAUSER` (checked per lane in the handler). The lane's token owner has no pause power on a",
            'linked lane (increment 2g, EVM parity: no token-admin pause); it can always unlink.',
          ]
        },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetLanePauseParams' } }]
    },
    {
      name: 'setLanePoolData'
      docs: [
        "Sets a lane's own pool-data format and factory UID, used while its CONNECTION class is",
        'inline (the group chain record as remaining account when linked). Lane owner only.',
      ]
      accounts: [
        {
          name: 'state'
          isMut: false
          isSigner: false
          docs: [
            '`State` keeps no bump, so its address is bound through its mint: only `initialize` creates',
            '`State` accounts, at `[POOL_STATE_SEED, mint]`.',
          ]
        },
        {
          name: 'chainConfigV2'
          isMut: true
          isSigner: false
          docs: ['Resized by the handler, which keeps the body (see `LaneConfigV2::store`).']
        },
        {
          name: 'chainConfig'
          isMut: true
          isSigner: false
          docs: [
            '`LANE_EXTENDED_MARKER`). Loaded and checked at its PDA by the handler (it keeps no bump).',
          ]
        },
        {
          name: 'group'
          isMut: false
          isSigner: false
          isOptional: true
          docs: [
            "The lane's group, when the lane is linked (increment 2g): its roles authorize the write.",
          ]
        },
        {
          name: 'authority'
          isMut: true
          isSigner: true
          docs: [
            'An unlinked lane: its token owner (`State.owner`). A linked lane: `CONFIG` or',
            '`TOKEN_MANAGER` for the UID (EVM token profile), or `REMOTE_POOL` for the format (EVM',
            '`useLegacyPoolDataOnSend`); checked by the handler.',
          ]
        },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetLanePoolDataParams' } }]
    },
    {
      name: 'setMemberLaneInline'
      docs: [
        'Writes one inline record of a lane linked to the group: `CONFIG`, `TOKEN_MANAGER` or the',
        'type role of the fields it changes.',
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'chainConfig'; isMut: true; isSigner: false },
        { name: 'chainConfigV2'; isMut: true; isSigner: false; docs: ['handler.'] },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetMemberLaneInlineParams' } }]
    },
    {
      name: 'setMemberRemoteTokens'
      docs: ["Replaces members' remote tokens (batched; pool owner)."]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        {
          name: 'groupRegistry'
          isMut: true
          isSigner: false
          docs: ['join. Loaded and checked by the handlers.']
        },
        {
          name: 'groupApprover'
          isMut: false
          isSigner: true
          isOptional: true
          docs: [
            '`join_group` only: a `CONFIG` or `TOKEN_MANAGER` holder (EVM token registration), required',
            'unless the group has open membership.',
          ]
        },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetMemberRemoteTokensParams' } }]
    },
    {
      name: 'setParityCutover'
      docs: [
        "The group owner's one-way 2h cutover: revision-0 lanes and unbound rate-limit records fail",
        'closed from then on. Every chain record is a remaining account.',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: []
    },
    {
      name: 'setPolicyDefault'
      docs: [
        "Sets one class of a named policy's default and writes it into every chain record of the",
        'policy that follows the default (all of them as remaining accounts).',
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'policy'; isMut: true; isSigner: false },
        {
          name: 'authority'
          isMut: false
          isSigner: true
          docs: [
            '`CONFIG`, `POLICY`, or the type roles of the fields the write changes (checked by the',
            'handler).',
          ]
        },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetPolicyDefaultParams' } }]
    },
    {
      name: 'setPolicyEngine'
      docs: [
        "Sets a security section's policy engine (attach on the new one, detach on the old one",
        'unless `skip_detach`).',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true; docs: ['Checked by the handler.'] },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetPolicyEngineParams' } }]
    },
    {
      name: 'setPolicyRateLimitBucket'
      docs: [
        'Sets one bucket config of a RATE_LIMIT default or record (G17). `CONFIG`, `POLICY` or',
        '`RATE_LIMIT`.',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true; docs: ['Checked by the handler.'] },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetPolicyRateLimitBucketParams' } }]
    },
    {
      name: 'setRateLimitAdmin'
      docs: [
        'Sets the rate-limit admin for a token pool.',
        'The rate-limit admin may call set_chain_rate_limit without being the pool owner.',
      ]
      accounts: [
        { name: 'state'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
      ]
      args: [{ name: 'mint'; type: 'publicKey' }, { name: 'newRateLimitAdmin'; type: 'publicKey' }]
    },
    {
      name: 'setRateLimitDecimals'
      docs: [
        "Binds a RATE_LIMIT target's decimals with an on-chain proof (G2): `Begin`, the",
        'permissionless `Prove` steps, `Finish`, or `Cancel`.',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true; docs: ['Checked by the handler.'] },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetRateLimitDecimalsParams' } }]
    },
    {
      name: 'setRmn'
      docs: [
        "Updates the RMN Remote address on an individual token pool's State.",
        'Only callable by the upgrade authority if they also own the pool.',
      ]
      accounts: [
        { name: 'state'; isMut: true; isSigner: false },
        { name: 'mint'; isMut: false; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'program'; isMut: false; isSigner: false },
        { name: 'programData'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'rmnAddress'; type: 'publicKey' }]
    },
    {
      name: 'setRouter'
      docs: [
        "Updates the router address on an individual token pool's State.",
        'Changes the expected signer for lock/burn and release/mint calls.',
        'Only callable by the upgrade authority if they also own the pool.',
      ]
      accounts: [
        { name: 'state'; isMut: true; isSigner: false },
        { name: 'mint'; isMut: false; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'program'; isMut: false; isSigner: false },
        { name: 'programData'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'newRouter'; type: 'publicKey' }]
    },
    {
      name: 'setTokenPause'
      docs: [
        'Increment 2h (G9): a token-wide pause per direction of mints in a group, kept in a tail of',
        "each mint's `State` (remaining accounts: `State` and a relationship proof per mint).",
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        {
          name: 'authority'
          isMut: true
          isSigner: true
          docs: [
            'Setting needs the group owner or `PAUSER`, clearing the group owner or `UNPAUSER` (checked',
            'by the handler). Pays the rent of a new tail.',
          ]
        },
        {
          name: 'tokenOwner'
          isMut: false
          isSigner: true
          isOptional: true
          docs: [
            "The mints' token owner (`State.config.owner`): its signature proves the relationship of a",
            'mint that is neither a member nor linked yet (a pause before join).',
          ]
        },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SetTokenPauseParams' } }]
    },
    {
      name: 'syncGroupCcvs'
      docs: ["Copies a chain record's CCVs into member lanes (permissionless, batched)."]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupChainPolicy'; isMut: false; isSigner: false },
        {
          name: 'payer'
          isMut: true
          isSigner: true
          docs: ['Anyone: the copy is group-authorized data. Pays any growth of the lane accounts.']
        },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SyncGroupCcvsParams' } }]
    },
    {
      name: 'syncPolicyCcvs'
      docs: [
        "Copies a named policy's chain record CCVs into the lanes taking SECURITY from it",
        '(permissionless, batched).',
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        {
          name: 'policyChainRecord'
          isMut: false
          isSigner: false
          docs: [
            "The policy's record for `params.remote_chain_selector`, PDA-checked by the handler against",
            '`[POLICY_SEED, group, params.policy_id]` with its stored bump.',
          ]
        },
        {
          name: 'payer'
          isMut: true
          isSigner: true
          docs: ['Anyone: the copy is group-authorized data. Pays any growth of the lane accounts.']
        },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'SyncPolicyCcvsParams' } }]
    },
    {
      name: 'transferGroupOwnership'
      docs: [
        'Proposes a new group owner, who calls `accept_group_ownership` once the admin delay has',
        'passed; `Pubkey::default()` schedules a renounce (`renounce_group_ownership`).',
      ]
      accounts: [
        { name: 'group'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'TransferGroupOwnershipParams' } }]
    },
    {
      name: 'transferListAdmin'
      docs: ['Proposes a new admin for an allowlist or blocklist (current admin).']
      accounts: [
        { name: 'list'; isMut: true; isSigner: false },
        {
          name: 'authority'
          isMut: false
          isSigner: true
          docs: [
            'The admin (transfer) or the proposed admin (accept), checked by the handler. For an',
            "allowlist, also its group's owner, who may always propose a new admin (review 2e S1).",
          ]
        },
        {
          name: 'group'
          isMut: false
          isSigner: false
          isOptional: true
          docs: ["The allowlist's group, when its owner transfers the admin role."]
        },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'TransferListAdminParams' } }]
    },
    {
      name: 'transferMintAuthorityToMultisig'
      docs: [
        'Transfers the mint authority from the pool-signer PDA to a multisig.',
        'Used when an operator wants shared, multi-party control over minting.',
        'Only the program upgrade authority may invoke this.',
      ]
      accounts: [
        { name: 'state'; isMut: true; isSigner: false },
        { name: 'mint'; isMut: true; isSigner: false },
        { name: 'tokenProgram'; isMut: false; isSigner: false },
        { name: 'poolSigner'; isMut: false; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'newMultisigMintAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
        { name: 'programData'; isMut: false; isSigner: false },
      ]
      args: []
    },
    {
      name: 'transferMintAuthorityToPdaSigner'
      docs: [
        'Transfers the mint authority back from a multisig to the pool-signer PDA.',
        'Used during migration cleanup to revert from a multisig back to direct',
        'pool-signer control.',
      ]
      accounts: [
        { name: 'state'; isMut: false; isSigner: false },
        { name: 'mint'; isMut: true; isSigner: false },
        { name: 'tokenProgram'; isMut: false; isSigner: false },
        { name: 'poolSigner'; isMut: false; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'currentMintAuthorityAccount'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
        { name: 'programData'; isMut: false; isSigner: false },
      ]
      args: []
    },
    {
      name: 'transferOwnership'
      docs: [
        'Initiates an ownership transfer for this token pool to a new proposed owner.',
        'The proposed owner must call accept_ownership to complete the handover.',
      ]
      accounts: [
        { name: 'state'; isMut: true; isSigner: false },
        { name: 'mint'; isMut: false; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
      ]
      args: [{ name: 'proposedOwner'; type: 'publicKey' }]
    },
    {
      name: 'typeVersion'
      docs: [
        'Returns the program type (name) and version string encoded at build time.',
        'Offchain code calls this to confirm which program and version is deployed',
        'before sending any other instruction.',
      ]
      accounts: []
      args: []
      returns: 'string'
    },
    {
      name: 'unlinkLanes'
      docs: [
        'Unlinks lanes of one chain from a group, restoring their own configuration (batched).',
      ]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupChainPolicy'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'UnlinkLanesParams' } }]
    },
    {
      name: 'updateDefaultRmn'
      docs: [
        'Updates the default RMN Remote address stored in PoolConfig.',
        'New token pools created after this call will use the new RMN Remote.',
      ]
      accounts: [
        { name: 'config'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'program'; isMut: false; isSigner: false },
        { name: 'programData'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'rmnAddress'; type: 'publicKey' }]
    },
    {
      name: 'updateDefaultRouter'
      docs: [
        'Updates the default router address stored in PoolConfig.',
        'New token pools created after this call will use the new router.',
      ]
      accounts: [
        { name: 'config'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'program'; isMut: false; isSigner: false },
        { name: 'programData'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'routerAddress'; type: 'publicKey' }]
    },
    {
      name: 'updateSelfServedAllowed'
      docs: [
        'Enables or disables self-served pool initialization.',
        'When enabled, any mint authority may create a pool for their mint',
        'without requiring the program upgrade authority.',
      ]
      accounts: [
        { name: 'config'; isMut: true; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'program'; isMut: false; isSigner: false },
        { name: 'programData'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'selfServedAllowed'; type: 'bool' }]
    },
    {
      name: 'withdrawFeeTokens'
      docs: [
        'Sweeps the fees this pool accrued for `mint` in a single fee token into a recipient token',
        "account of the pool owner's choosing. Restricted to the pool owner.",
        '',
        'If `amount` is provided, only the requested amount is transferred. Otherwise (if None) the',
        'entire balance is transferred.',
      ]
      accounts: [
        { name: 'state'; isMut: false; isSigner: false },
        {
          name: 'mint'
          isMut: false
          isSigner: false
          docs: [
            'The token this pool wraps. Unrelated to `fee_token_mint`, but part of the fee vault seeds.',
          ]
        },
        { name: 'feeVault'; isMut: false; isSigner: false },
        { name: 'feeVaultTokenAccount'; isMut: true; isSigner: false },
        {
          name: 'recipient'
          isMut: true
          isSigner: false
          docs: [
            'Where the fees go. Freely chosen by the pool owner, unlike the executor and the CCVs, which',
            'pin the destination to a `fee_aggregator` held in their config.',
          ]
        },
        {
          name: 'feeTokenMint'
          isMut: false
          isSigner: false
          docs: [
            'The token the fees were billed in, which is whatever the sender paid with, so a pool',
            'accrues one vault ATA per fee token it has ever been paid in.',
          ]
        },
        { name: 'feeTokenProgram'; isMut: false; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        {
          name: 'groupMember'
          isMut: false
          isSigner: false
          docs: [
            "member whose fees only the group's `FEE_COLLECTOR` withdraws (`withdraw_member_fee_tokens`),",
            'as on EVM. Not read otherwise.',
          ]
        },
      ]
      args: [{ name: 'amount'; type: { option: 'u64' } }]
    },
    {
      name: 'withdrawMemberFeeTokens'
      docs: ["Withdraws a group member's fees in one fee token. `FEE_COLLECTOR` only."]
      accounts: [
        { name: 'group'; isMut: false; isSigner: false },
        { name: 'groupMember'; isMut: false; isSigner: false },
        { name: 'mint'; isMut: false; isSigner: false },
        { name: 'feeVault'; isMut: false; isSigner: false },
        { name: 'feeVaultTokenAccount'; isMut: true; isSigner: false },
        {
          name: 'recipient'
          isMut: true
          isSigner: false
          docs: ['Any account of the fee token (EVM `withdrawFeeTokens` recipient).']
        },
        { name: 'feeTokenMint'; isMut: false; isSigner: false },
        { name: 'feeTokenProgram'; isMut: false; isSigner: false },
        { name: 'authority'; isMut: false; isSigner: true },
        { name: 'eventAuthority'; isMut: false; isSigner: false },
        { name: 'program'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'amount'; type: { option: 'u64' } }]
    },
  ]
  accounts: [
    {
      name: 'allowlist'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'bump'; type: 'u8' },
          { name: 'group'; type: 'publicKey' },
          { name: 'listId'; type: 'publicKey' },
          { name: 'admin'; type: 'publicKey' },
          { name: 'proposedAdmin'; type: 'publicKey' },
          { name: 'enabled'; type: 'bool' },
          { name: 'entryCount'; type: 'u32' },
          { name: 'reserved'; type: { array: ['u8', 32] } },
        ]
      }
    },
    {
      name: 'blocklist'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'bump'; type: 'u8' },
          { name: 'creator'; type: 'publicKey' },
          { name: 'blocklistId'; type: 'publicKey' },
          { name: 'admin'; type: 'publicKey' },
          { name: 'proposedAdmin'; type: 'publicKey' },
          { name: 'entryCount'; type: 'u32' },
          { name: 'reserved'; type: { array: ['u8', 32] } },
        ]
      }
    },
    {
      name: 'chainConfig'
      type: { kind: 'struct'; fields: [{ name: 'base'; type: { defined: 'BaseChain' } }] }
    },
    {
      name: 'chainConfigOverride'
      type: {
        kind: 'struct'
        fields: [
          { name: 'bump'; type: 'u8' },
          { name: 'version'; type: 'u8' },
          { name: 'base'; type: { defined: 'BaseOverrideConfig' } },
        ]
      }
    },
    {
      name: 'chainConfigV2'
      type: {
        kind: 'struct'
        fields: [
          { name: 'bump'; type: 'u8' },
          { name: 'version'; type: 'u8' },
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'mint'; type: 'publicKey' },
          {
            name: 'allowedFinalityConfig'
            docs: [
              'Allowed finality policy for *outbound* (lock_or_burn) transfers on this lane.',
              "Mirrors EVM's pool-wide `s_allowedFinalityConfig`. Zero-initialized",
              '(`WAIT_FOR_FINALITY`) means only full-finality transfers are permitted.',
            ]
            type: { defined: 'FinalityConfig' }
          },
          { name: 'tokenTransferFeeConfig'; type: { defined: 'TokenTransferFeeConfig' } },
          { name: 'ccvConfig'; type: { defined: 'CCVConfig' } },
        ]
      }
    },
    {
      name: 'group'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'bump'; type: 'u8' },
          {
            name: 'groupId'
            docs: ['Chosen by the creator; only used to derive the address.']
            type: 'publicKey'
          },
          { name: 'owner'; type: 'publicKey' },
          { name: 'proposedOwner'; type: 'publicKey' },
          {
            name: 'legacyRoles'
            docs: [
              'The 2a-2f roles, read only by `migrate_group`, which clears them. Kept in place so every',
              'later field keeps its offset (the resolvers read `hook_lookup_table` from a version-1 group).',
            ]
            type: { defined: 'LegacyGroupRoles' }
          },
          {
            name: 'maxBpsFee'
            docs: [
              "Cap on every BPS fee of the group's records. Only the owner can change it, and only down.",
            ]
            type: 'u16'
          },
          {
            name: 'openMembership'
            docs: [
              'When set, joining needs only the lane owner; otherwise the group owner must co-sign.',
            ]
            type: 'bool'
          },
          {
            name: 'paused'
            docs: [
              'Mirrors `GroupChainPolicy.group_paused`, so records added while paused start paused.',
            ]
            type: 'bool'
          },
          {
            name: 'minCcvActivationDelay'
            docs: [
              'Minimum notice, in seconds, for a scheduled CCV change (at most',
              '`MAX_MIN_CCV_ACTIVATION_DELAY`). A decrease waits out the notice in force (see',
              '`pending_min_ccv_activation_delay`).',
            ]
            type: 'u64'
          },
          { name: 'defaultPolicy'; type: { defined: 'PolicySections' } },
          {
            name: 'ccvEpochCounter'
            docs: [
              'Group-wide CCV epoch counter: every scheduled set of the group (default or chain record)',
              'takes the next value, so no two sets ever share an epoch (review 2c B1).',
            ]
            type: 'u64'
          },
          {
            name: 'pendingMinCcvActivationDelay'
            docs: [
              'A lowered `min_ccv_activation_delay`, applied from `pending_min_ccv_activation_delay_at`',
              '(0 = none).',
            ]
            type: 'u64'
          },
          { name: 'pendingMinCcvActivationDelayAt'; type: 'i64' },
          {
            name: 'nextPolicyId'
            docs: [
              'Named policies are numbered `0..next_policy_id` (`create_policy` takes the next id), so the',
              'group can enumerate them (`observe_group`), closed ones leaving gaps.',
            ]
            type: 'u32'
          },
          {
            name: 'securityGeneration'
            docs: [
              'Bumped on every ownership acceptance (review 2d S3). Named SECURITY records carry the',
              'generation they were last reset or written in; a record from an older generation fails closed',
              'until the new owner resets it (`reset_policy_security`).',
            ]
            type: 'u32'
          },
          {
            name: 'hookLookupTable'
            docs: [
              "An address lookup table the owner keeps with the group's static hook accounts (named",
              'records, hook authority, engine program and statics). The resolvers return it with the hook',
              'accounts, so a lane with four named slots and every hook still fits a transaction (review 2e',
              'S4). Carved from `reserved`: `Pubkey::default()` = none.',
            ]
            type: 'publicKey'
          },
          {
            name: 'chainSelectors'
            docs: [
              'Chains the group has a `GroupChainPolicy` for (at most `MAX_GROUP_CHAINS`). Group-wide',
              'writes take all of them.',
            ]
            type: { vec: 'u64' }
          },
          {
            name: 'roles'
            docs: [
              'The EVM roles and their holders (increment 2g). Appended after the variable-size',
              '`chain_selectors`: a version-1 account is shorter than any table, so it never decodes as one.',
              'Boxed (same encoding): the 1,548-byte table kept the decoded `Group` within the SBF stack',
              'frame once `parity` was added (2h).',
            ]
            type: { defined: 'GroupRoleTable' }
          },
          {
            name: 'admin'
            docs: [
              "The owner's `DEFAULT_ADMIN_ROLE` rules (admin delay, transfer schedule) and the group fee",
              'recipient (2g B5, B6), after the role table.',
            ]
            type: { defined: 'GroupAdminRules' }
          },
          {
            name: 'parity'
            docs: [
              'The 2h parity state (version 3, §8.1): the G2 decimals binding and its proof session, and',
              'the one-way cutover. Appended after `admin`; `migrate_group` writes it zero-filled.',
            ]
            type: { defined: 'GroupParity2h' }
          },
        ]
      }
    },
    {
      name: 'groupChainPolicy'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'bump'; type: 'u8' },
          { name: 'group'; type: 'publicKey' },
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'inheritsDefault'
            docs: [
              'One bit per `PolicyClass` (`PolicyClass::bit`): the class follows the group default.',
            ]
            type: 'u16'
          },
          { name: 'groupPaused'; type: 'bool' },
          { name: 'pausedOutbound'; type: 'bool' },
          { name: 'pausedInbound'; type: 'bool' },
          {
            name: 'memberLaneCount'
            docs: [
              'Lanes linked to the group on this chain. A record with members cannot be closed.',
            ]
            type: 'u32'
          },
          { name: 'policy'; type: { defined: 'PolicySections' } },
          {
            name: 'poolDataDemand'
            docs: ["What the member lanes need from `policy`'s pool-data settings."]
            type: { defined: 'PoolDataDemand' }
          },
          {
            name: 'maxBpsFee'
            docs: [
              'Mirror of `Group.max_bps_fee`, written by `add_group_chain` and `set_group_settings`, so the',
              'transfer path enforces the cap on any policy-sourced fee without another account (review 2d',
              'S2). `max_bps_fee_set` = false only on records written before the mirror existed.',
            ]
            type: 'u16'
          },
          { name: 'maxBpsFeeSet'; type: 'bool' },
          {
            name: 'securityGeneration'
            docs: ['Mirror of `Group.security_generation`, written on ownership acceptance.']
            type: 'u32'
          },
          {
            name: 'laneMode'
            docs: [
              'Group-driven lanes on this chain (increment 2f, `set_group_chain_lanes`): none, every',
              "member, or the members in the subset bitmap stored after the record's fixed allocation",
              '(see [`GROUP_CHAIN_POLICY_FIXED_LEN`]). Carved from `reserved`: older records read `Off`.',
            ]
            type: { defined: 'GroupLaneMode' }
          },
          {
            name: 'drivenLanesPaused'
            docs: [
              'Group-driven lanes on this chain are paused in both directions (they can be materialized',
              'and inspected, not used). Enabling a chain from `Off` must set it (review 2f S2); clearing it',
              'needs the owner or `unpauser`. Hand-linked lanes ignore it.',
            ]
            type: 'bool'
          },
          {
            name: 'rateLimitDecimals'
            docs: [
              "Mirror of the group's rate-limit decimals binding (G2); meaningful when",
              '`rate_limit_decimals_set`.',
            ]
            type: 'u8'
          },
          { name: 'rateLimitDecimalsSet'; type: 'bool' },
          {
            name: 'parityCutover'
            docs: ['Mirror of `Group.parity.parity_cutover` (§7.5), read on every linked transfer.']
            type: 'bool'
          },
          {
            name: 'bindingSession'
            docs: [
              'The binding session (`Group.parity.binding_session_counter`) the counters below belong to.',
            ]
            type: 'u32'
          },
          {
            name: 'bindingProved'
            docs: ['Lanes of this record counted in `binding_session`.']
            type: 'u32'
          },
          {
            name: 'bindingStranded'
            docs: [
              'Lanes counted with other decimals under `force` (they fail their transfers once bound).',
            ]
            type: 'u32'
          },
          { name: 'reserved'; type: { array: ['u8', 27] } },
        ]
      }
    },
    {
      name: 'policy'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'bump'; type: 'u8' },
          { name: 'group'; type: 'publicKey' },
          { name: 'policyId'; type: 'u32' },
          {
            name: 'classes'
            docs: [
              'One bit per `PolicyClass` (`PolicyClass::bit`) the policy carries. Lanes may take only',
              'these classes from it, and only these sections are written.',
            ]
            type: 'u16'
          },
          { name: 'defaultPolicy'; type: { defined: 'PolicySections' } },
          {
            name: 'securityGeneration'
            docs: [
              "The group's `security_generation` this policy's SECURITY default was last reset or written in.",
            ]
            type: 'u32'
          },
          {
            name: 'rateLimitDecimals'
            docs: [
              'Version 2: the rate-limit decimals binding of a policy carrying RATE_LIMIT (G2).',
            ]
            type: 'u8'
          },
          { name: 'rateLimitDecimalsSet'; type: 'bool' },
          { name: 'reserved'; type: { array: ['u8', 58] } },
          {
            name: 'chainSelectors'
            docs: [
              'Chains the policy has a `PolicyChainRecord` for. A policy with records cannot be closed',
              '(`PolicyHasRecords`); policy-wide writes take all of them.',
            ]
            type: { vec: 'u64' }
          },
        ]
      }
    },
    {
      name: 'policyChainRecord'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'bump'; type: 'u8' },
          { name: 'policy'; type: 'publicKey' },
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'group'; type: 'publicKey' },
          {
            name: 'classes'
            docs: ["Copied from the policy at creation (fixed for the policy's life)."]
            type: 'u16'
          },
          { name: 'inheritsDefault'; type: 'u16' },
          {
            name: 'laneRefCount'
            docs: [
              'Lanes referencing this record for any class. A record in use cannot be closed',
              '(`PolicyInUse`).',
            ]
            type: 'u32'
          },
          { name: 'sections'; type: { defined: 'PolicySections' } },
          {
            name: 'poolDataDemand'
            docs: ["What the referencing lanes need from `sections`' pool-data settings."]
            type: { defined: 'PoolDataDemand' }
          },
          {
            name: 'securityGeneration'
            docs: [
              "The group's `security_generation` this record's SECURITY section was last reset or written",
              'in; an older one fails transfers closed (review 2d S3).',
            ]
            type: 'u32'
          },
          {
            name: 'rateLimitDecimals'
            docs: ["Mirror of the policy's rate-limit decimals binding (G2)."]
            type: 'u8'
          },
          { name: 'rateLimitDecimalsSet'; type: 'bool' },
          {
            name: 'bindingSession'
            docs: ['See `GroupChainPolicy::binding_session` and the counters after it.']
            type: 'u32'
          },
          { name: 'bindingProved'; type: 'u32' },
          { name: 'bindingStranded'; type: 'u32' },
          { name: 'reserved'; type: { array: ['u8', 45] } },
        ]
      }
    },
    {
      name: 'poolConfig'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'selfServedAllowed'; type: 'bool' },
          { name: 'router'; type: 'publicKey' },
          { name: 'rmnRemote'; type: 'publicKey' },
        ]
      }
    },
    {
      name: 'state'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'config'; type: { defined: 'BaseConfig' } },
        ]
      }
    },
  ]
  types: [
    {
      name: 'ActivateGroupCcvsNowParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: { option: 'u64' } },
          { name: 'policyId'; type: { option: 'u32' } },
          { name: 'outbound'; type: { vec: 'publicKey' } },
          { name: 'inbound'; type: { vec: 'publicKey' } },
        ]
      }
    },
    {
      name: 'AddGroupChainParams'
      type: { kind: 'struct'; fields: [{ name: 'remoteChainSelector'; type: 'u64' }] }
    },
    {
      name: 'Allowlist'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'bump'; type: 'u8' },
          { name: 'group'; type: 'publicKey' },
          { name: 'listId'; type: 'publicKey' },
          { name: 'admin'; type: 'publicKey' },
          { name: 'proposedAdmin'; type: 'publicKey' },
          { name: 'enabled'; type: 'bool' },
          { name: 'entryCount'; type: 'u32' },
          { name: 'reserved'; type: { array: ['u8', 32] } },
        ]
      }
    },
    {
      name: 'ApplyListUpdatesParams'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'adds'
            docs: [
              'Entries to add: senders (32-byte keys) for an allowlist; addresses of any chain (normalized',
              'before hashing) for a blocklist. Their entry PDAs follow as remaining accounts (writable),',
              'then those of `removes`, in order.',
            ]
            type: { vec: 'bytes' }
          },
          { name: 'removes'; type: { vec: 'bytes' } },
        ]
      }
    },
    {
      name: 'AssignLanePoliciesParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'typeSource'
            docs: [
              'Per `PolicyType` (by `PolicyType::index`): 0 = inline, 1 = the group default, 2..=5 = the',
              'named policy in `policy_slots[source - 2]`. Applied to every lane of the batch. Each lane',
              'keeps its trust source (`set_member_lane_inline(RemotePools)`); it is cleared when',
              'RemotePool leaves inline.',
            ]
            type: { array: ['u8', 6] }
          },
          {
            name: 'policySlots'
            docs: [
              'The named policies (`Policy` accounts) the slots hold; unused slots are the default key. A',
              "slot a lane's trust source names counts as used.",
            ]
            type: { array: ['publicKey', 4] }
          },
          {
            name: 'recordCount'
            docs: [
              'How many leading remaining accounts are `PolicyChainRecord`s (writable): every record',
              'referenced before or after by any lane of the batch, for this chain.',
            ]
            type: 'u8'
          },
          {
            name: 'trustedPoolsSource'
            docs: [
              "`Some`: also sets each lane's trust source (`ChainConfigV2Ext.trusted_pools_source`: 0",
              'none, 1 the group record, `2..=5` a named slot), as `set_member_lane_inline(RemotePools)`',
              "would, in the same call; RemotePool must then be inline (the slot is RemotePool's, §5.4).",
              'A named trust record must carry RemotePool and is counted in its `lane_ref_count` (M4).',
              '`None`: each lane keeps its trust source.',
            ]
            type: { option: 'u8' }
          },
        ]
      }
    },
    {
      name: 'BaseChain'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remote'; type: { defined: 'RemoteConfig' } },
          { name: 'inboundRateLimit'; type: { defined: 'RateLimitTokenBucket' } },
          { name: 'outboundRateLimit'; type: { defined: 'RateLimitTokenBucket' } },
        ]
      }
    },
    {
      name: 'BaseConfig'
      type: {
        kind: 'struct'
        fields: [
          { name: 'tokenProgram'; type: 'publicKey' },
          { name: 'mint'; type: 'publicKey' },
          { name: 'decimals'; type: 'u8' },
          { name: 'poolSigner'; type: 'publicKey' },
          { name: 'poolTokenAccount'; type: 'publicKey' },
          { name: 'owner'; type: 'publicKey' },
          { name: 'proposedOwner'; type: 'publicKey' },
          { name: 'rateLimitAdmin'; type: 'publicKey' },
          { name: 'routerOnrampAuthority'; type: 'publicKey' },
          { name: 'router'; type: 'publicKey' },
          {
            name: 'rebalancer'
            docs: [
              'Set the rebalancer address for the pool; if set to the default "no rebalance" address',
              '(Pubkey::default()), no rebalance is allowed.',
            ]
            type: 'publicKey'
          },
          {
            name: 'canAcceptLiquidity'
            docs: [
              'DEPRECATED: this field is no longer enforced at runtime. It is kept for backward',
              'compatibility (no PDA migration) and is always initialized to `true`.',
              'To disable inflows operationally, set the rebalancer to `Pubkey::default()`.',
            ]
            type: 'bool'
          },
          { name: 'listEnabled'; type: 'bool' },
          { name: 'allowList'; type: { vec: 'publicKey' } },
          { name: 'rmnRemote'; type: 'publicKey' },
        ]
      }
    },
    {
      name: 'BaseOverrideConfig'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'mint'; type: 'publicKey' },
          { name: 'inboundRateLimit'; type: { defined: 'RateLimitTokenBucket' } },
          { name: 'outboundRateLimit'; type: { defined: 'RateLimitTokenBucket' } },
          { name: 'overrideType'; type: { defined: 'PoolChainConfigOverrideType' } },
        ]
      }
    },
    {
      name: 'BindingStep'
      docs: ['One step of a binding session (§1.3).']
      type: {
        kind: 'enum'
        variants: [
          {
            name: 'Begin'
            fields: [{ name: 'decimals'; type: 'u8' }, { name: 'force'; type: 'bool' }]
          },
          { name: 'Prove'; fields: [{ name: 'remoteChainSelector'; type: 'u64' }] },
          { name: 'Finish'; fields: [{ name: 'acceptProved'; type: 'bool' }] },
          { name: 'Cancel' },
        ]
      }
    },
    {
      name: 'Blocklist'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'bump'; type: 'u8' },
          { name: 'creator'; type: 'publicKey' },
          { name: 'blocklistId'; type: 'publicKey' },
          { name: 'admin'; type: 'publicKey' },
          { name: 'proposedAdmin'; type: 'publicKey' },
          { name: 'entryCount'; type: 'u32' },
          { name: 'reserved'; type: { array: ['u8', 32] } },
        ]
      }
    },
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
      name: 'ChainConfig'
      type: { kind: 'struct'; fields: [{ name: 'base'; type: { defined: 'BaseChain' } }] }
    },
    {
      name: 'ChainConfigOverride'
      type: {
        kind: 'struct'
        fields: [
          { name: 'bump'; type: 'u8' },
          { name: 'version'; type: 'u8' },
          { name: 'base'; type: { defined: 'BaseOverrideConfig' } },
        ]
      }
    },
    {
      name: 'ChainConfigV2'
      type: {
        kind: 'struct'
        fields: [
          { name: 'bump'; type: 'u8' },
          { name: 'version'; type: 'u8' },
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'mint'; type: 'publicKey' },
          {
            name: 'allowedFinalityConfig'
            docs: [
              'Allowed finality policy for *outbound* (lock_or_burn) transfers on this lane.',
              "Mirrors EVM's pool-wide `s_allowedFinalityConfig`. Zero-initialized",
              '(`WAIT_FOR_FINALITY`) means only full-finality transfers are permitted.',
            ]
            type: { defined: 'FinalityConfig' }
          },
          { name: 'tokenTransferFeeConfig'; type: { defined: 'TokenTransferFeeConfig' } },
          { name: 'ccvConfig'; type: { defined: 'CCVConfig' } },
        ]
      }
    },
    {
      name: 'ClearRecordLegacyPoolsParams'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'remoteChainSelector'
            docs: [
              '`Some(chain)`: exactly one record, of `chain`. `None`: every record passed (to clear every',
              'record of the group or of a policy, pass all of them).',
            ]
            type: { option: 'u64' }
          },
          {
            name: 'policyId'
            docs: [
              "`None`: the records are the group's chain records. `Some(id)`: they are the named policy",
              "`id`'s chain records.",
            ]
            type: { option: 'u32' }
          },
        ]
      }
    },
    {
      name: 'CloseGroupLanesParams'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'recordCount'
            docs: [
              'The leading remaining accounts are the named policy chain records (writable) the lanes',
              "reference: their references are released (review 2f S1). The group owner's wallet follows",
              'them, then the lanes.',
            ]
            type: 'u8'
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
      name: 'CreateAllowlistParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'listId'; type: 'publicKey' },
          {
            name: 'enabled'
            docs: ["Fixed for the list's life (EVM constructor-time `allowlistEnabled`)."]
            type: 'bool'
          },
          { name: 'admin'; type: 'publicKey' },
        ]
      }
    },
    {
      name: 'CreateBlocklistParams'
      type: {
        kind: 'struct'
        fields: [{ name: 'blocklistId'; type: 'publicKey' }, { name: 'admin'; type: 'publicKey' }]
      }
    },
    {
      name: 'CreateGroupParams'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'groupId'
            docs: ["Any key the creator picks; the group's address is `[GROUP_SEED, group_id]`."]
            type: 'publicKey'
          },
          {
            name: 'maxBpsFee'
            docs: [
              "Cap on every BPS fee the group's records may charge (at most 10,000). `None` sets",
              '`DEFAULT_GROUP_MAX_BPS_FEE` (1,000). After creation the cap can only go down.',
            ]
            type: { option: 'u16' }
          },
          {
            name: 'openMembership'
            docs: ["When set, lane owners join without the group owner's signature."]
            type: 'bool'
          },
          {
            name: 'minCcvActivationDelay'
            docs: ['Minimum notice, in seconds, for a scheduled CCV change.']
            type: 'u64'
          },
          {
            name: 'rateLimitDecimals'
            docs: [
              "The decimals the group's rate limits are expressed in (G2, required): every lane taking",
              'RATE_LIMIT from the group must be of a mint with these decimals.',
            ]
            type: 'u8'
          },
        ]
      }
    },
    {
      name: 'CreatePolicyParams'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'policyId'
            docs: [
              "Must be the group's `next_policy_id`: policies are numbered from 0 so the group can enumerate",
              "them. The policy's address is `[POLICY_SEED, group, policy_id_le]`.",
            ]
            type: 'u32'
          },
          {
            name: 'classes'
            docs: [
              'One bit per type (`PolicyType::bit`) the policy carries; at least one. Creating it needs the',
              'role of every type it carries (or `CONFIG`, `POLICY`).',
            ]
            type: 'u16'
          },
          {
            name: 'rateLimitDecimals'
            docs: [
              'The decimals of its rate limits (G2): required when `classes` carries RATE_LIMIT, refused',
              'otherwise (`RateLimitDecimalsRequired`).',
            ]
            type: { option: 'u8' }
          },
        ]
      }
    },
    {
      name: 'DeleteChainConfigOverrideParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'mint'; type: 'publicKey' },
          { name: 'overrideType'; type: { defined: 'PoolChainConfigOverrideType' } },
        ]
      }
    },
    {
      name: 'DeriveAccountsResponse'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'askAgainWith'
            type: { vec: { defined: 'base_token_pool::v1::CcipAccountMeta' } }
          },
          {
            name: 'accountsToSave'
            type: { vec: { defined: 'base_token_pool::v1::CcipAccountMeta' } }
          },
          { name: 'lookUpTablesToSave'; type: { vec: 'publicKey' } },
          { name: 'currentStage'; type: 'string' },
          { name: 'nextStage'; type: 'string' },
        ]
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
      name: 'DetachMemberLanesParams'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'recordCount'
            docs: [
              'The leading remaining accounts are the named policy chain records (writable) the lanes',
              "reference; the group owner's wallet (the fallback receiver) follows them, then the lanes.",
            ]
            type: 'u8'
          },
        ]
      }
    },
    {
      name: 'EditPolicyChainRecordParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'policyId'; type: 'u32' },
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'section'
            docs: [
              'Written to the chain record, which stops following the policy default for that class.',
            ]
            type: { defined: 'PolicySection' }
          },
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
      name: 'GetFeeParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'amount'; type: 'u64' },
          { name: 'localToken'; type: 'publicKey' },
          { name: 'feeToken'; type: 'publicKey' },
          { name: 'requestedFinalityConfig'; type: { defined: 'FinalityConfig' } },
          { name: 'tokenArgs'; type: 'bytes' },
        ]
      }
    },
    {
      name: 'GetFeeResult'
      type: {
        kind: 'struct'
        fields: [
          { name: 'destGasLimit'; type: 'u32' },
          { name: 'destBytesOverhead'; type: 'u32' },
          { name: 'fee'; type: 'u32' },
          { name: 'tokenFeeBps'; type: 'u16' },
          { name: 'isEnabled'; type: 'bool' },
        ]
      }
    },
    {
      name: 'GetRequiredCCVsIn'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'amount'
            docs: [
              'Token amount used to determine the required CCVs.',
              '',
              "For inbound transfers, the amount is denominated in the remote token's decimals",
              'and must be converted to local token decimals before applying amount-based CCV',
              'policies. For outbound transfers, the amount is already denominated in local',
              "token decimals, but is the gross amount before the pool's in-token BPS fee: the",
              'pool deducts that fee before applying amount-based CCV policies, as it only sends',
              'the post-fee remainder cross-chain. Inbound amounts are already post-fee.',
            ]
            type: { defined: 'ProtocolAmount' }
          },
          { name: 'localToken'; type: 'publicKey' },
          { name: 'direction'; type: { defined: 'MessageDirection' } },
          { name: 'requestedFinalityConfig'; type: { defined: 'FinalityConfig' } },
        ]
      }
    },
    {
      name: 'GetRequiredCCVsOut'
      type: { kind: 'struct'; fields: [{ name: 'requiredCcvs'; type: { vec: 'publicKey' } }] }
    },
    {
      name: 'Group'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'bump'; type: 'u8' },
          {
            name: 'groupId'
            docs: ['Chosen by the creator; only used to derive the address.']
            type: 'publicKey'
          },
          { name: 'owner'; type: 'publicKey' },
          { name: 'proposedOwner'; type: 'publicKey' },
          {
            name: 'legacyRoles'
            docs: [
              'The 2a-2f roles, read only by `migrate_group`, which clears them. Kept in place so every',
              'later field keeps its offset (the resolvers read `hook_lookup_table` from a version-1 group).',
            ]
            type: { defined: 'LegacyGroupRoles' }
          },
          {
            name: 'maxBpsFee'
            docs: [
              "Cap on every BPS fee of the group's records. Only the owner can change it, and only down.",
            ]
            type: 'u16'
          },
          {
            name: 'openMembership'
            docs: [
              'When set, joining needs only the lane owner; otherwise the group owner must co-sign.',
            ]
            type: 'bool'
          },
          {
            name: 'paused'
            docs: [
              'Mirrors `GroupChainPolicy.group_paused`, so records added while paused start paused.',
            ]
            type: 'bool'
          },
          {
            name: 'minCcvActivationDelay'
            docs: [
              'Minimum notice, in seconds, for a scheduled CCV change (at most',
              '`MAX_MIN_CCV_ACTIVATION_DELAY`). A decrease waits out the notice in force (see',
              '`pending_min_ccv_activation_delay`).',
            ]
            type: 'u64'
          },
          { name: 'defaultPolicy'; type: { defined: 'PolicySections' } },
          {
            name: 'ccvEpochCounter'
            docs: [
              'Group-wide CCV epoch counter: every scheduled set of the group (default or chain record)',
              'takes the next value, so no two sets ever share an epoch (review 2c B1).',
            ]
            type: 'u64'
          },
          {
            name: 'pendingMinCcvActivationDelay'
            docs: [
              'A lowered `min_ccv_activation_delay`, applied from `pending_min_ccv_activation_delay_at`',
              '(0 = none).',
            ]
            type: 'u64'
          },
          { name: 'pendingMinCcvActivationDelayAt'; type: 'i64' },
          {
            name: 'nextPolicyId'
            docs: [
              'Named policies are numbered `0..next_policy_id` (`create_policy` takes the next id), so the',
              'group can enumerate them (`observe_group`), closed ones leaving gaps.',
            ]
            type: 'u32'
          },
          {
            name: 'securityGeneration'
            docs: [
              'Bumped on every ownership acceptance (review 2d S3). Named SECURITY records carry the',
              'generation they were last reset or written in; a record from an older generation fails closed',
              'until the new owner resets it (`reset_policy_security`).',
            ]
            type: 'u32'
          },
          {
            name: 'hookLookupTable'
            docs: [
              "An address lookup table the owner keeps with the group's static hook accounts (named",
              'records, hook authority, engine program and statics). The resolvers return it with the hook',
              'accounts, so a lane with four named slots and every hook still fits a transaction (review 2e',
              'S4). Carved from `reserved`: `Pubkey::default()` = none.',
            ]
            type: 'publicKey'
          },
          {
            name: 'chainSelectors'
            docs: [
              'Chains the group has a `GroupChainPolicy` for (at most `MAX_GROUP_CHAINS`). Group-wide',
              'writes take all of them.',
            ]
            type: { vec: 'u64' }
          },
          {
            name: 'roles'
            docs: [
              'The EVM roles and their holders (increment 2g). Appended after the variable-size',
              '`chain_selectors`: a version-1 account is shorter than any table, so it never decodes as one.',
              'Boxed (same encoding): the 1,548-byte table kept the decoded `Group` within the SBF stack',
              'frame once `parity` was added (2h).',
            ]
            type: { defined: 'GroupRoleTable' }
          },
          {
            name: 'admin'
            docs: [
              "The owner's `DEFAULT_ADMIN_ROLE` rules (admin delay, transfer schedule) and the group fee",
              'recipient (2g B5, B6), after the role table.',
            ]
            type: { defined: 'GroupAdminRules' }
          },
          {
            name: 'parity'
            docs: [
              'The 2h parity state (version 3, §8.1): the G2 decimals binding and its proof session, and',
              'the one-way cutover. Appended after `admin`; `migrate_group` writes it zero-filled.',
            ]
            type: { defined: 'GroupParity2h' }
          },
        ]
      }
    },
    {
      name: 'GroupAdminRules'
      docs: [
        "The group owner's `DEFAULT_ADMIN_ROLE` rules (OpenZeppelin `AccessControlDefaultAdminRules`,",
        "EVM `PoolConfigManager` parity, 2g B6) and the group's fee recipient (2g B5). Stored after the",
        'role table. Schedules are unix seconds; 0 = none. A schedule has passed once `at < now`,',
        "exactly OpenZeppelin's `_hasSchedulePassed` (`schedule < block.timestamp`): at `now == at` it has",
        'not, so even a zero delay is accepted only from the next second.',
      ]
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'delay'
            docs: [
              'The admin delay (`defaultAdminDelay`) until `pending_delay_at`; 0 for a new or migrated',
              'group, as the EVM `PoolConfigManager`.',
            ]
            type: 'u64'
          },
          {
            name: 'pendingDelay'
            docs: ['The delay that applies from `pending_delay_at` (`pendingDefaultAdminDelay`).']
            type: 'u64'
          },
          { name: 'pendingDelayAt'; type: 'i64' },
          {
            name: 'transferAt'
            docs: [
              'When the pending ownership transfer (`Group.proposed_owner`) can be accepted, or, with no',
              'proposed owner, when the owner can renounce (`pendingDefaultAdmin` schedule); 0 = none.',
            ]
            type: 'i64'
          },
          {
            name: 'feeRecipient'
            docs: [
              "Receives a leaving member's fee vault balance (`close_group_members`); set only by",
              '`FEE_COLLECTOR` (EVM: only it collects fees). Required before any join and before a',
              'renounce; never cleared once set.',
            ]
            type: 'publicKey'
          },
        ]
      }
    },
    {
      name: 'GroupChainPolicy'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'bump'; type: 'u8' },
          { name: 'group'; type: 'publicKey' },
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'inheritsDefault'
            docs: [
              'One bit per `PolicyClass` (`PolicyClass::bit`): the class follows the group default.',
            ]
            type: 'u16'
          },
          { name: 'groupPaused'; type: 'bool' },
          { name: 'pausedOutbound'; type: 'bool' },
          { name: 'pausedInbound'; type: 'bool' },
          {
            name: 'memberLaneCount'
            docs: [
              'Lanes linked to the group on this chain. A record with members cannot be closed.',
            ]
            type: 'u32'
          },
          { name: 'policy'; type: { defined: 'PolicySections' } },
          {
            name: 'poolDataDemand'
            docs: ["What the member lanes need from `policy`'s pool-data settings."]
            type: { defined: 'PoolDataDemand' }
          },
          {
            name: 'maxBpsFee'
            docs: [
              'Mirror of `Group.max_bps_fee`, written by `add_group_chain` and `set_group_settings`, so the',
              'transfer path enforces the cap on any policy-sourced fee without another account (review 2d',
              'S2). `max_bps_fee_set` = false only on records written before the mirror existed.',
            ]
            type: 'u16'
          },
          { name: 'maxBpsFeeSet'; type: 'bool' },
          {
            name: 'securityGeneration'
            docs: ['Mirror of `Group.security_generation`, written on ownership acceptance.']
            type: 'u32'
          },
          {
            name: 'laneMode'
            docs: [
              'Group-driven lanes on this chain (increment 2f, `set_group_chain_lanes`): none, every',
              "member, or the members in the subset bitmap stored after the record's fixed allocation",
              '(see [`GROUP_CHAIN_POLICY_FIXED_LEN`]). Carved from `reserved`: older records read `Off`.',
            ]
            type: { defined: 'GroupLaneMode' }
          },
          {
            name: 'drivenLanesPaused'
            docs: [
              'Group-driven lanes on this chain are paused in both directions (they can be materialized',
              'and inspected, not used). Enabling a chain from `Off` must set it (review 2f S2); clearing it',
              'needs the owner or `unpauser`. Hand-linked lanes ignore it.',
            ]
            type: 'bool'
          },
          {
            name: 'rateLimitDecimals'
            docs: [
              "Mirror of the group's rate-limit decimals binding (G2); meaningful when",
              '`rate_limit_decimals_set`.',
            ]
            type: 'u8'
          },
          { name: 'rateLimitDecimalsSet'; type: 'bool' },
          {
            name: 'parityCutover'
            docs: ['Mirror of `Group.parity.parity_cutover` (§7.5), read on every linked transfer.']
            type: 'bool'
          },
          {
            name: 'bindingSession'
            docs: [
              'The binding session (`Group.parity.binding_session_counter`) the counters below belong to.',
            ]
            type: 'u32'
          },
          {
            name: 'bindingProved'
            docs: ['Lanes of this record counted in `binding_session`.']
            type: 'u32'
          },
          {
            name: 'bindingStranded'
            docs: [
              'Lanes counted with other decimals under `force` (they fail their transfers once bound).',
            ]
            type: 'u32'
          },
          { name: 'reserved'; type: { array: ['u8', 27] } },
        ]
      }
    },
    {
      name: 'GroupChainPolicyObservation'
      type: {
        kind: 'struct'
        fields: [
          { name: 'observationVersion'; type: 'u16' },
          { name: 'typeVersion'; type: 'string' },
          { name: 'version'; type: 'u8' },
          { name: 'group'; type: 'publicKey' },
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'inheritsDefault'; type: 'u16' },
          { name: 'groupPaused'; type: 'bool' },
          { name: 'pausedOutbound'; type: 'bool' },
          { name: 'pausedInbound'; type: 'bool' },
          { name: 'memberLaneCount'; type: 'u32' },
          { name: 'policy'; type: { defined: 'PolicySections' } },
          {
            name: 'rateLimitDecimals'
            docs: ["The record's rate-limit decimals binding (G2); `None` = unbound."]
            type: { option: 'u8' }
          },
          { name: 'parityCutover'; type: 'bool' },
          {
            name: 'bindingSession'
            docs: [
              'The binding session the two counters below belong to, and the lanes counted in it.',
            ]
            type: 'u32'
          },
          { name: 'bindingProved'; type: 'u32' },
          { name: 'bindingStranded'; type: 'u32' },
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
      name: 'GroupObservation'
      docs: [
        "A group's root, without its default policy (read it from any chain record that inherits, or",
        'from the account): return data is capped at 1,024 bytes.',
      ]
      type: {
        kind: 'struct'
        fields: [
          { name: 'observationVersion'; type: 'u16' },
          { name: 'typeVersion'; type: 'string' },
          { name: 'version'; type: 'u8' },
          { name: 'groupId'; type: 'publicKey' },
          { name: 'owner'; type: 'publicKey' },
          { name: 'proposedOwner'; type: 'publicKey' },
          {
            name: 'roleHolderCounts'
            docs: [
              'Holders per role, by `GroupRole` index (increment 2g); `observe_group_role` lists them.',
              'The full table does not fit the 1,024-byte return data.',
            ]
            type: { array: ['u8', 12] }
          },
          { name: 'maxBpsFee'; type: 'u16' },
          { name: 'openMembership'; type: 'bool' },
          { name: 'paused'; type: 'bool' },
          { name: 'chainSelectors'; type: { vec: 'u64' } },
          {
            name: 'nextPolicyId'
            docs: [
              'Named policies are numbered `0..next_policy_id` (closed ones leave gaps): the list an owner',
              'reviews after an ownership change.',
            ]
            type: 'u32'
          },
          { name: 'securityGeneration'; type: 'u32' },
          { name: 'minCcvActivationDelay'; type: 'u64' },
          {
            name: 'hookLookupTable'
            docs: [
              '`Pubkey::default()`: none. Its authority (if not frozen) can close it: review it after a',
              "hand-over (appended; `observation_version` is ccip_common's shared constant).",
            ]
            type: 'publicKey'
          },
          {
            name: 'parity'
            docs: [
              '2h (appended): the G2 rate-limit decimals binding, the open binding session, if any, and',
              'the one-way parity cutover.',
            ]
            type: { defined: 'GroupParity2h' }
          },
        ]
      }
    },
    {
      name: 'GroupParity2h'
      docs: [
        'The 2h parity state of a group (`Group.parity`, group version 3, §8.1): the G2 rate-limit',
        'decimals binding and its proof session, and the one-way cutover. Zero-filled by',
        '`migrate_group`: unbound, no cutover, no session.',
      ]
      type: {
        kind: 'struct'
        fields: [
          { name: 'rateLimitDecimals'; type: 'u8' },
          { name: 'rateLimitDecimalsSet'; type: 'bool' },
          { name: 'parityCutover'; type: 'bool' },
          { name: 'bindingSessionCounter'; type: 'u32' },
          { name: 'bindingActive'; type: 'bool' },
          { name: 'bindingTargetPolicy'; type: 'u32' },
          { name: 'bindingTargetIsPolicy'; type: 'bool' },
          { name: 'bindingDecimals'; type: 'u8' },
          { name: 'bindingForce'; type: 'bool' },
          { name: 'reserved'; type: { array: ['u8', 49] } },
        ]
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
      name: 'GroupRoleParams'
      docs: ['`grant_role` and `revoke_role` (OpenZeppelin `grantRole(role, account)`).']
      type: {
        kind: 'struct'
        fields: [
          { name: 'role'; type: { defined: 'GroupRole' } },
          { name: 'account'; type: 'publicKey' },
        ]
      }
    },
    {
      name: 'GroupRoleSet'
      docs: ['The holders of one role: the first `count` entries of `holders`.']
      type: {
        kind: 'struct'
        fields: [
          { name: 'count'; type: 'u8' },
          { name: 'holders'; type: { array: ['publicKey', 4] } },
        ]
      }
    },
    {
      name: 'GroupRoleTable'
      docs: [
        "Every role's holders, indexed by [`GroupRole::index`] (increment 2g, EVM `AccessControl`",
        'parity). Bounded at `MAX_ROLE_HOLDERS` per role: a fixed 1,548 bytes, so the group never moves',
        'on a grant, and a check is at most four 32-byte compares.',
      ]
      type: {
        kind: 'struct'
        fields: [{ name: 'sets'; type: { array: [{ defined: 'GroupRoleSet' }, 12] } }]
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
      name: 'HookObservation'
      docs: [
        "A security section's hooks and who controls them (review 2e S1, N5, N10): what a new owner",
        'reviews after a hand-over. The admins are filled when the lists are passed as remaining',
        'accounts. A lane escapes these hooks when its SECURITY is inline, or comes from another record',
        '(a detached chain record, or a named policy without hooks).',
      ]
      type: {
        kind: 'struct'
        fields: [
          { name: 'observationVersion'; type: 'u16' },
          {
            name: 'record'
            docs: ['The record observed: a `Group` or `Policy` (its default) or one chain record.']
            type: 'publicKey'
          },
          { name: 'hook'; type: { option: { defined: 'HookConfig' } } },
          { name: 'allowlistAdmin'; type: { option: 'publicKey' } },
          { name: 'blocklistAdmin'; type: { option: 'publicKey' } },
          {
            name: 'hookAuthority'
            docs: ["The pool's signer on engine calls for this record's group."]
            type: 'publicKey'
          },
        ]
      }
    },
    {
      name: 'InheritGroupDefaultParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'policyType'
            docs: [
              'The chain record copies the default for this type and follows it from now on. Connection',
              'and RemotePool have no default (`NoDefaultForPolicyType`).',
            ]
            type: { defined: 'PolicyType' }
          },
        ]
      }
    },
    {
      name: 'InitChainConfigOverrideParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'mint'; type: 'publicKey' },
          { name: 'overrideType'; type: { defined: 'PoolChainConfigOverrideType' } },
          { name: 'inbound'; type: { defined: 'RateLimitConfig' } },
          { name: 'outbound'; type: { defined: 'RateLimitConfig' } },
        ]
      }
    },
    {
      name: 'InitGroupLaneEntry'
      type: {
        kind: 'struct'
        fields: [
          { name: 'mint'; type: 'publicKey' },
          {
            name: 'remote'
            docs: [
              "The lane's inline connection: remote token, decimals and the remote pools it trusts itself.",
            ]
            type: { defined: 'RemoteConfig' }
          },
        ]
      }
    },
    {
      name: 'InitGroupLanesParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'typeSource'
            docs: ['As `LinkLanesParams::type_source`.']
            type: { array: ['u8', 6] }
          },
          {
            name: 'allowLegacyFromOwnPools'
            docs: ['As `LinkLanesParams::allow_legacy_from_own_pools`.']
            type: 'bool'
          },
          {
            name: 'poolDataFormat'
            docs: [
              'The pool data the new lanes send while their RemotePool is inline (G8, EVM',
              '`useLegacyPoolDataOnSend`): no implicit value, `Long` toward EVM MultiTokenPools, `Legacy32`',
              'only toward standard pools.',
            ]
            type: { defined: 'PoolDataFormat' }
          },
          { name: 'lanes'; type: { vec: { defined: 'InitGroupLaneEntry' } } },
        ]
      }
    },
    {
      name: 'InlineRemotePool'
      docs: [
        'One own pool of a linked lane (`set_member_lane_inline(RemotePools)`, EVM inline remote pool',
        'record): its address and whether it may send legacy pool data (EVM',
        "`allowLegacyPoolDataOnReceive`, default `false`, independent of the lane's send format).",
      ]
      type: {
        kind: 'struct'
        fields: [
          { name: 'address'; type: { defined: 'RemoteAddress' } },
          { name: 'allowLegacyPoolDataOnReceive'; type: 'bool' },
        ]
      }
    },
    {
      name: 'JoinGroupEntry'
      type: {
        kind: 'struct'
        fields: [
          { name: 'mint'; type: 'publicKey' },
          {
            name: 'remoteTokens'
            docs: ["The remote tokens the member's group-driven lanes are created with, by chain."]
            type: { vec: { defined: 'MemberRemoteToken' } }
          },
        ]
      }
    },
    {
      name: 'JoinGroupParams'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'rentReceiver'
            docs: ["Receives the members' rent when they close (the first remaining account)."]
            type: 'publicKey'
          },
          { name: 'members'; type: { vec: { defined: 'JoinGroupEntry' } } },
        ]
      }
    },
    {
      name: 'LaneGroupObservation'
      docs: ['What a lane actually applies, per class, after resolving its group link.']
      type: {
        kind: 'struct'
        fields: [
          { name: 'observationVersion'; type: 'u16' },
          { name: 'typeVersion'; type: 'string' },
          { name: 'mint'; type: 'publicKey' },
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'group'
            docs: ['`Pubkey::default()` when the lane is not linked.']
            type: 'publicKey'
          },
          { name: 'classSource'; type: { array: ['u8', 4] } },
          {
            name: 'outboundPaused'
            docs: [
              'Whether a transfer in each direction is paused at any level (group, chain, lane).',
            ]
            type: 'bool'
          },
          { name: 'inboundPaused'; type: 'bool' },
          { name: 'lanePausedOutbound'; type: 'bool' },
          { name: 'lanePausedInbound'; type: 'bool' },
          { name: 'allowedFinalityConfig'; type: { defined: 'FinalityConfig' } },
          { name: 'feeConfig'; type: { option: { defined: 'TokenTransferFeeConfig' } } },
          {
            name: 'inboundRateLimit'
            docs: ['The buckets as of now under the configs the lane applies.']
            type: { defined: 'RateLimiterObservation' }
          },
          { name: 'outboundRateLimit'; type: { defined: 'RateLimiterObservation' } },
          { name: 'ftfInboundRateLimit'; type: { option: { defined: 'RateLimiterObservation' } } },
          { name: 'ftfOutboundRateLimit'; type: { option: { defined: 'RateLimiterObservation' } } },
          {
            name: 'extRevision'
            docs: ['The lane tail revision: 0 = the 2g rules until `migrate_lanes`, 1 = 2h.']
            type: 'u8'
          },
          {
            name: 'typeSource'
            docs: [
              'The stored source of each policy type, by `PolicyType` index (0 inline, 1 the group record,',
              '`2..=5` named slot `n - 2`). Revision 0: RemotePool and DestOverhead follow Connection and',
              'Fee.',
            ]
            type: { array: ['u8', 6] }
          },
          {
            name: 'trustedPoolsSource'
            docs: [
              'The record whose pools the lane trusts while RemotePool is inline (same encoding; 0 none).',
            ]
            type: 'u8'
          },
          {
            name: 'ownPoolLegacy'
            docs: ["Bit `i`: the lane's own pool `i` may send legacy pool data."]
            type: 'u32'
          },
          {
            name: 'rateLimitProofSession'
            docs: ['The binding session that last counted this lane (G2 proof).']
            type: 'u32'
          },
          {
            name: 'inlineHook'
            docs: [
              "The hooks of the lane's inline SECURITY (G3); applied only while SECURITY is inline.",
            ]
            type: { option: { defined: 'HookConfig' } }
          },
          {
            name: 'tokenPauseGroup'
            docs: [
              "The token's pause (G9) from the `State` tail: the group holding it (default: none) and the",
              'directions paused. Only lanes linked to that group apply it.',
            ]
            type: 'publicKey'
          },
          { name: 'tokenPausedOutbound'; type: 'bool' },
          { name: 'tokenPausedInbound'; type: 'bool' },
          {
            name: 'tokenDecimals'
            docs: [
              "The mint's decimals and the binding of the record the lane's RATE_LIMIT comes from (`None`",
              'when inline or unbound): a transfer needs them equal once bound, and bound after cutover.',
            ]
            type: 'u8'
          },
          { name: 'rateLimitDecimals'; type: { option: 'u8' } },
          { name: 'parityCutover'; type: 'bool' },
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
      name: 'LinkLanesParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'typeSource'
            docs: [
              "Per `PolicyType` (by `PolicyType::index`): 0 = the lane's own (inline) fields, 1 = the group",
              'default. Named policies are assigned after the link (`assign_lane_policies`).',
            ]
            type: { array: ['u8', 6] }
          },
          {
            name: 'allowLegacyFromOwnPools'
            docs: [
              'Every own pool of each lane may send legacy pool data (`own_pool_legacy`, G4); default',
              '`false`. `true` needs the `group_approver` even under open membership (Q8).',
            ]
            type: 'bool'
          },
        ]
      }
    },
    {
      name: 'LockOrBurnInV1'
      type: {
        kind: 'struct'
        fields: [
          { name: 'receiver'; type: 'bytes' },
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'originalSender'; type: 'publicKey' },
          { name: 'amount'; type: 'u64' },
          { name: 'localToken'; type: 'publicKey' },
          {
            name: 'msgTotalNonce'
            docs: [
              "DEPRECATED. The onramp's full nonce for this message, keyed by `original_sender` and",
              '`remote_chain_selector`. Still populated with a real value by the 1.6 onramp',
              "(`ccip-router`'s `instructions_v1/v1/onramp.rs`), but hard-coded to `0` by `ccip_send_v2`,",
              'which no longer tracks per-sender nonces.',
              '',
              'The only pool that reads it is `cctp-token-pool`, which uses it as a PDA seed for the',
              "`cctp_message_sent_event` account (see that program's `lib.rs` and `derive.rs`). A constant",
              '`0` would therefore collide across messages — so the `0` is only sound because a CCTP v1 pool',
              'can never be reached from `ccip_send_v2`:',
              '',
              '- CCTP and Lombard are the only v1 pools that set `implements_account_resolution`.',
              "- `TokenTransferContext::new` (the router's `instructions/common.rs`) verifies the",
              '`TokenAdminRegistry` PDA and then rejects `interface_version == 1` &&',
              '`implements_account_resolution` with `UnsupportedPoolV1ResolutionOnLaneV2`. That runs in',
              '`ccip_send_v2` before any pool CPI, so it is the authoritative gate; the account-resolution',
              'stage (`ccip_send/resolve_accounts/token_transfer_static.rs`) rejects the same combination',
              'earlier, but is only advisory since callers can build the transaction themselves.',
              '- `set_pool_interface_implementation` additionally refuses to register',
              '`implements_account_resolution` below `interface_version` 2. The runtime check still',
              'matters because registries migrated from 1.6 can carry the v1/resolution combination.',
              '',
              'Removing the field outright is a breaking change to the v1 pool interface, so it stays until',
              'the 1.6 lane is retired. Anything that starts consuming it must not assume it is meaningful',
              'on the v2 lane.',
            ]
            type: 'u64'
          },
        ]
      }
    },
    {
      name: 'LockOrBurnInV2'
      type: {
        kind: 'struct'
        fields: [
          { name: 'receiver'; type: 'bytes' },
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'originalSender'; type: 'publicKey' },
          { name: 'amount'; type: 'u64' },
          { name: 'localToken'; type: 'publicKey' },
          { name: 'requestedFinalityConfig'; type: { defined: 'FinalityConfig' } },
          { name: 'tokenArgs'; type: 'bytes' },
        ]
      }
    },
    {
      name: 'LockOrBurnOutV1'
      type: {
        kind: 'struct'
        fields: [
          { name: 'destTokenAddress'; type: { defined: 'RemoteAddress' } },
          { name: 'destPoolData'; type: 'bytes' },
        ]
      }
    },
    {
      name: 'LockOrBurnOutV2'
      type: {
        kind: 'struct'
        fields: [
          { name: 'destTokenAddress'; type: { defined: 'RemoteAddress' } },
          { name: 'destPoolData'; type: 'bytes' },
          { name: 'destTokenAmount'; type: 'u64' },
        ]
      }
    },
    {
      name: 'MemberLaneInlineUpdate'
      docs: ['One inline record of a linked lane.']
      type: {
        kind: 'enum'
        variants: [
          { name: 'Remote'; fields: [{ defined: 'RemoteConfig' }] },
          {
            name: 'RateLimits'
            fields: [
              { name: 'inbound'; type: { defined: 'RateLimitConfig' } },
              { name: 'outbound'; type: { defined: 'RateLimitConfig' } },
            ]
          },
          {
            name: 'FtfRateLimits'
            fields: [
              { name: 'inbound'; type: { defined: 'RateLimitConfig' } },
              { name: 'outbound'; type: { defined: 'RateLimitConfig' } },
            ]
          },
          {
            name: 'ConfigV2'
            fields: [
              { name: 'allowedFinalityConfig'; type: { defined: 'FinalityConfig' } },
              { name: 'tokenTransferFeeConfig'; type: { defined: 'TokenTransferFeeConfig' } },
              { name: 'ccvConfig'; type: { defined: 'CCVConfig' } },
            ]
          },
          {
            name: 'RemotePools'
            fields: [
              { name: 'pools'; type: { vec: { defined: 'InlineRemotePool' } } },
              { name: 'trustedPoolsSource'; type: 'u8' },
            ]
          },
          {
            name: 'RateLimitBucket'
            fields: [
              { name: 'direction'; type: { defined: 'MessageDirection' } },
              { name: 'fastFinality'; type: 'bool' },
              { name: 'config'; type: { defined: 'RateLimitConfig' } },
            ]
          },
          {
            name: 'SecurityHooks'
            fields: [
              { name: 'allowlist'; type: { option: 'publicKey' } },
              { name: 'blocklist'; type: { option: 'publicKey' } },
            ]
          },
          {
            name: 'SecurityPolicyEngine'
            fields: [
              { name: 'engine'; type: { option: { defined: 'PolicyEngineConfig' } } },
              { name: 'skipDetach'; type: 'bool' },
            ]
          },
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
      name: 'MigrateLanesParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'recordCount'
            docs: [
              'How many leading remaining accounts are named `PolicyChainRecord`s (writable): the records',
              "of this chain the batch's lanes reach (each at least the one their `CONNECTION` and `FEE`",
              'come from, when named).',
            ]
            type: 'u8'
          },
        ]
      }
    },
    {
      name: 'MigrateRecordsParams'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'policyId'
            docs: [
              "`None`: the group's chain records. `Some(id)`: the named policy `id` (its `Policy` is the",
              'first remaining account, then its chain records).',
            ]
            type: { option: 'u32' }
          },
        ]
      }
    },
    {
      name: 'NestedResolveAccountsParams'
      docs: [
        'Resolution parameters used by nested resolvers. Rather than the full ix_data and a metadata',
        'field, they have an opaque `cpi_resolution_inputs` field that doubles as both. The caller',
        'of the nested resolution is responsible for correctly encoding it by consulting',
        'the documentation.',
      ]
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'caller'
            docs: ['The account expected to sign the final instruction being resolved.']
            type: 'publicKey'
          },
          {
            name: 'callerProgram'
            docs: [
              'The program ID that derived `caller` and is driving this resolution (the router on the',
              'send side, the offramp on the execute side).',
            ]
            type: 'publicKey'
          },
          {
            name: 'cpiResolutionInputs'
            docs: [
              'Will be deserialized into a type the nested resolver understands. For what to',
              "send in the first stage of nested resolution, consult the nested resolver's documentation.",
            ]
            type: 'bytes'
          },
        ]
      }
    },
    {
      name: 'NestedResolveAccountsResponse'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'askAgainWith'
            docs: [
              'In the next resolution round, call the resolution method',
              'including these accounts (all read-only).',
            ]
            type: { vec: 'publicKey' }
          },
          {
            name: 'accountsToSave'
            docs: [
              'Append these accounts to a separate accumulator list. Once',
              '`next_ix_discriminator` is empty, this accumulated list',
              'contains all accounts for the instruction of interest.',
            ]
            type: { vec: { defined: 'ccip_common::resolution::CcipAccountMeta' } }
          },
          {
            name: 'lookupTablesToSave'
            docs: [
              'Append these lookup tables to a separate accumulator list.',
              'Once resolution is complete, the accumulated list contains all',
              'LUTs that the instruction of interest can use.',
            ]
            type: { vec: 'publicKey' }
          },
          {
            name: 'nextCpiResolutionInputs'
            docs: ['If nonempty, perform another resolution stage with these inputs.']
            type: 'bytes'
          },
        ]
      }
    },
    {
      name: 'ObserveGroupRoleParams'
      docs: ['`observe_group_role`: the role whose holders are returned.']
      type: { kind: 'struct'; fields: [{ name: 'role'; type: { defined: 'GroupRole' } }] }
    },
    {
      name: 'ObserveLaneGroupParams'
      type: {
        kind: 'struct'
        fields: [{ name: 'remoteChainSelector'; type: 'u64' }, { name: 'mint'; type: 'publicKey' }]
      }
    },
    {
      name: 'PauseDirection'
      docs: [
        'The directions `set_token_pause` writes (EVM `pauseTokens` / `unpauseTokens` direction).',
      ]
      type: {
        kind: 'enum'
        variants: [{ name: 'Outbound' }, { name: 'Inbound' }, { name: 'Both' }]
      }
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
      name: 'Policy'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'bump'; type: 'u8' },
          { name: 'group'; type: 'publicKey' },
          { name: 'policyId'; type: 'u32' },
          {
            name: 'classes'
            docs: [
              'One bit per `PolicyClass` (`PolicyClass::bit`) the policy carries. Lanes may take only',
              'these classes from it, and only these sections are written.',
            ]
            type: 'u16'
          },
          { name: 'defaultPolicy'; type: { defined: 'PolicySections' } },
          {
            name: 'securityGeneration'
            docs: [
              "The group's `security_generation` this policy's SECURITY default was last reset or written in.",
            ]
            type: 'u32'
          },
          {
            name: 'rateLimitDecimals'
            docs: [
              'Version 2: the rate-limit decimals binding of a policy carrying RATE_LIMIT (G2).',
            ]
            type: 'u8'
          },
          { name: 'rateLimitDecimalsSet'; type: 'bool' },
          { name: 'reserved'; type: { array: ['u8', 58] } },
          {
            name: 'chainSelectors'
            docs: [
              'Chains the policy has a `PolicyChainRecord` for. A policy with records cannot be closed',
              '(`PolicyHasRecords`); policy-wide writes take all of them.',
            ]
            type: { vec: 'u64' }
          },
        ]
      }
    },
    {
      name: 'PolicyChainParams'
      type: {
        kind: 'struct'
        fields: [{ name: 'policyId'; type: 'u32' }, { name: 'remoteChainSelector'; type: 'u64' }]
      }
    },
    {
      name: 'PolicyChainRecord'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'bump'; type: 'u8' },
          { name: 'policy'; type: 'publicKey' },
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'group'; type: 'publicKey' },
          {
            name: 'classes'
            docs: ["Copied from the policy at creation (fixed for the policy's life)."]
            type: 'u16'
          },
          { name: 'inheritsDefault'; type: 'u16' },
          {
            name: 'laneRefCount'
            docs: [
              'Lanes referencing this record for any class. A record in use cannot be closed',
              '(`PolicyInUse`).',
            ]
            type: 'u32'
          },
          { name: 'sections'; type: { defined: 'PolicySections' } },
          {
            name: 'poolDataDemand'
            docs: ["What the referencing lanes need from `sections`' pool-data settings."]
            type: { defined: 'PoolDataDemand' }
          },
          {
            name: 'securityGeneration'
            docs: [
              "The group's `security_generation` this record's SECURITY section was last reset or written",
              'in; an older one fails transfers closed (review 2d S3).',
            ]
            type: 'u32'
          },
          {
            name: 'rateLimitDecimals'
            docs: ["Mirror of the policy's rate-limit decimals binding (G2)."]
            type: 'u8'
          },
          { name: 'rateLimitDecimalsSet'; type: 'bool' },
          {
            name: 'bindingSession'
            docs: ['See `GroupChainPolicy::binding_session` and the counters after it.']
            type: 'u32'
          },
          { name: 'bindingProved'; type: 'u32' },
          { name: 'bindingStranded'; type: 'u32' },
          { name: 'reserved'; type: { array: ['u8', 45] } },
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
      name: 'PolicyIdParams'
      type: { kind: 'struct'; fields: [{ name: 'policyId'; type: 'u32' }] }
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
      name: 'PolicySections'
      docs: [
        "One value per policy class: a group's default record (EVM's selector-0 record) and each of its",
        'chain records.',
      ]
      type: {
        kind: 'struct'
        fields: [
          { name: 'connection'; type: { defined: 'ConnectionPolicy' } },
          { name: 'fee'; type: { defined: 'FeePolicy' } },
          { name: 'rateLimit'; type: { defined: 'RateLimitPolicy' } },
          { name: 'security'; type: { defined: 'SecurityPolicy' } },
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
    {
      name: 'PoolChainConfigObservation'
      docs: ['Per-remote-chain configuration of a token pool, as observed by off-chain consumers.']
      type: {
        kind: 'struct'
        fields: [
          { name: 'observationVersion'; type: 'u16' },
          { name: 'typeVersion'; type: 'string' },
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'mint'; type: 'publicKey' },
          {
            name: 'remoteTokenAddress'
            docs: ['Token address on the remote chain, as raw bytes.']
            type: 'bytes'
          },
          { name: 'remoteDecimals'; type: 'u8' },
          {
            name: 'remotePoolAddresses'
            docs: [
              'Pool addresses on the remote chain, as raw bytes. More than one entry means earlier pool',
              'versions are still accepted as sources.',
            ]
            type: { vec: 'bytes' }
          },
          { name: 'inboundRateLimit'; type: { defined: 'RateLimiterObservation' } },
          { name: 'outboundRateLimit'; type: { defined: 'RateLimiterObservation' } },
        ]
      }
    },
    {
      name: 'PoolChainConfigOverrideObservation'
      docs: [
        'Per-remote-chain, per-override-type rate limit override of a token pool, as observed by',
        'off-chain consumers.',
        '',
        'Override PDAs are optional: when a lane has no override of the requested type, the observing',
        'instruction fails, which callers can read as "not overridden".',
      ]
      type: {
        kind: 'struct'
        fields: [
          { name: 'observationVersion'; type: 'u16' },
          { name: 'typeVersion'; type: 'string' },
          { name: 'version'; type: 'u8' },
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'mint'; type: 'publicKey' },
          {
            name: 'overrideType'
            docs: ['Which flavour of transfer this override applies to (e.g. fast transfers).']
            type: { defined: 'PoolChainConfigOverrideType' }
          },
          { name: 'inboundRateLimit'; type: { defined: 'RateLimiterObservation' } },
          { name: 'outboundRateLimit'; type: { defined: 'RateLimiterObservation' } },
        ]
      }
    },
    { name: 'PoolChainConfigOverrideType'; type: { kind: 'enum'; variants: [{ name: 'FTF' }] } },
    {
      name: 'PoolChainConfigV2Observation'
      docs: [
        'Per-remote-chain CCIP 2.0 configuration of a token pool, as observed by off-chain consumers.',
      ]
      type: {
        kind: 'struct'
        fields: [
          { name: 'observationVersion'; type: 'u16' },
          { name: 'typeVersion'; type: 'string' },
          { name: 'version'; type: 'u8' },
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'mint'; type: 'publicKey' },
          {
            name: 'thresholdAmount'
            docs: [
              'Transfer amount above which the threshold CCVs are additionally required. Zero disables the',
              'threshold lists.',
            ]
            type: 'u64'
          },
          { name: 'outboundCcvs'; type: { vec: 'publicKey' } },
          { name: 'thresholdOutboundCcvs'; type: { vec: 'publicKey' } },
          { name: 'inboundCcvs'; type: { vec: 'publicKey' } },
          { name: 'thresholdInboundCcvs'; type: { vec: 'publicKey' } },
          {
            name: 'allowedFinalityConfig'
            docs: ['Allowed finality policy for outbound (lock_or_burn) transfers on this lane.']
            type: { defined: 'FinalityConfig' }
          },
        ]
      }
    },
    {
      name: 'PoolConfig'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'selfServedAllowed'; type: 'bool' },
          { name: 'router'; type: 'publicKey' },
          { name: 'rmnRemote'; type: 'publicKey' },
        ]
      }
    },
    {
      name: 'PoolDataDemand'
      docs: [
        "What a chain record's member lanes need from its pool-data settings, counted at link, unlink,",
        'init and `set_lane_pool_data` (see [`PolicySections::validate_pool_data_fee`]). Members that',
        "take `CONNECTION` from the record without a UID are covered by the record's own format.",
      ]
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'feeInlineLong'
            docs: [
              'Members with DestOverhead from the record, an inline RemotePool sending the long format and',
              'no UID (2g: `FEE` and `CONNECTION`).',
            ]
            type: 'u32'
          },
          {
            name: 'feeUid'
            docs: ['Members with DestOverhead from the record and a UID (always the long format).']
            type: 'u32'
          },
          {
            name: 'connectionUid'
            docs: ['Members with RemotePool from the record and a UID.']
            type: 'u32'
          },
        ]
      }
    },
    {
      name: 'PoolDataFormat'
      docs: ['The remote pool data a lane emits on send.']
      type: { kind: 'enum'; variants: [{ name: 'Legacy32' }, { name: 'Long' }] }
    },
    {
      name: 'PoolStateObservation'
      docs: [
        'Per-mint configuration of a token pool, as observed by off-chain consumers.',
        '',
        'The allow list is reported as a count only, as its size is unbounded by configuration.',
      ]
      type: {
        kind: 'struct'
        fields: [
          { name: 'observationVersion'; type: 'u16' },
          { name: 'typeVersion'; type: 'string' },
          { name: 'version'; type: 'u8' },
          { name: 'tokenProgram'; type: 'publicKey' },
          { name: 'mint'; type: 'publicKey' },
          { name: 'decimals'; type: 'u8' },
          { name: 'poolSigner'; type: 'publicKey' },
          { name: 'poolTokenAccount'; type: 'publicKey' },
          { name: 'owner'; type: 'publicKey' },
          { name: 'proposedOwner'; type: 'publicKey' },
          { name: 'rateLimitAdmin'; type: 'publicKey' },
          { name: 'router'; type: 'publicKey' },
          { name: 'routerOnrampAuthority'; type: 'publicKey' },
          { name: 'rmnRemote'; type: 'publicKey' },
          {
            name: 'rebalancer'
            docs: [
              'Rebalancer, only meaningful for lock/release pools. The default pubkey means rebalancing is',
              'not allowed.',
            ]
            type: 'publicKey'
          },
          { name: 'listEnabled'; type: 'bool' },
          { name: 'allowListCount'; type: 'u32' },
        ]
      }
    },
    {
      name: 'ProtocolAmount'
      docs: [
        'CCIP 2.0 compatible cross-chain amount representation (u256 in big-endian bytes, based',
        'on abi.encodePacked)',
      ]
      type: { kind: 'struct'; fields: [{ name: 'beBytes'; type: { array: ['u8', 32] } }] }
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
      name: 'RateLimitTokenBucket'
      type: {
        kind: 'struct'
        fields: [
          { name: 'tokens'; type: 'u64' },
          { name: 'lastUpdated'; type: 'u64' },
          { name: 'cfg'; type: { defined: 'RateLimitConfig' } },
        ]
      }
    },
    {
      name: 'RateLimiterObservation'
      docs: ['State of one rate limiter bucket, as of the moment of observation.']
      type: {
        kind: 'struct'
        fields: [
          { name: 'isEnabled'; type: 'bool' },
          { name: 'capacity'; type: 'u64' },
          { name: 'rate'; type: 'u64' },
          {
            name: 'tokens'
            docs: [
              'Tokens available now: the stored balance plus the refill accrued since the bucket was last',
              "touched, capped at `capacity`. This is the value EVM's `getCurrent*RateLimiterState`",
              'returns, not the raw stored balance.',
            ]
            type: 'u64'
          },
          {
            name: 'lastUpdated'
            docs: [
              'Timestamp the `tokens` value corresponds to (the observation time, for an enabled bucket).',
            ]
            type: 'u64'
          },
        ]
      }
    },
    {
      name: 'ReleaseOrMintInV1'
      type: {
        kind: 'struct'
        fields: [
          { name: 'originalSender'; type: { defined: 'RemoteAddress' } },
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'receiver'; type: 'publicKey' },
          { name: 'amount'; type: { array: ['u8', 32] } },
          { name: 'localToken'; type: 'publicKey' },
          {
            name: 'sourcePoolAddress'
            docs: [
              '@dev WARNING: sourcePoolAddress should be checked prior to any processing of funds. Make sure it matches the',
              'expected pool address for the given remoteChainSelector.',
            ]
            type: { defined: 'RemoteAddress' }
          },
          { name: 'sourcePoolData'; type: 'bytes' },
          {
            name: 'offchainTokenData'
            docs: ['@dev WARNING: offchainTokenData is untrusted data.']
            type: 'bytes'
          },
        ]
      }
    },
    {
      name: 'ReleaseOrMintInV2'
      type: {
        kind: 'struct'
        fields: [
          { name: 'originalSender'; type: { defined: 'RemoteAddress' } },
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'receiver'; type: 'publicKey' },
          { name: 'amount'; type: { defined: 'ProtocolAmount' } },
          { name: 'localToken'; type: 'publicKey' },
          { name: 'sourcePoolAddress'; type: { defined: 'RemoteAddress' } },
          { name: 'sourcePoolData'; type: 'bytes' },
          { name: 'requestedFinalityConfig'; type: { defined: 'FinalityConfig' } },
          { name: 'receiverUsage'; type: { defined: 'SVMTokenReceiverUsage' } },
        ]
      }
    },
    {
      name: 'ReleaseOrMintOutV1'
      type: { kind: 'struct'; fields: [{ name: 'destinationAmount'; type: 'u64' }] }
    },
    {
      name: 'ReleaseOrMintOutV2'
      type: { kind: 'struct'; fields: [{ name: 'destinationAmount'; type: 'u64' }] }
    },
    {
      name: 'RemoteAddress'
      type: { kind: 'struct'; fields: [{ name: 'address'; type: 'bytes' }] }
    },
    {
      name: 'RemoteConfig'
      type: {
        kind: 'struct'
        fields: [
          { name: 'poolAddresses'; type: { vec: { defined: 'RemoteAddress' } } },
          { name: 'tokenAddress'; type: { defined: 'RemoteAddress' } },
          { name: 'decimals'; type: 'u8' },
        ]
      }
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
      name: 'RemoveGroupChainParams'
      type: { kind: 'struct'; fields: [{ name: 'remoteChainSelector'; type: 'u64' }] }
    },
    {
      name: 'RenounceGroupRoleParams'
      docs: ['`renounce_role`: the signer gives up `role` (OpenZeppelin `renounceRole`).']
      type: { kind: 'struct'; fields: [{ name: 'role'; type: { defined: 'GroupRole' } }] }
    },
    {
      name: 'ResetLaneBucketsParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'policyId'
            docs: [
              "`None`: lanes on the group default's RATE_LIMIT. `Some`: lanes on this named policy's, whose",
              'chain record is then the first remaining account (review 2d N2).',
            ]
            type: { option: 'u32' }
          },
        ]
      }
    },
    {
      name: 'ResetPolicySecurityParams'
      type: { kind: 'struct'; fields: [{ name: 'policyId'; type: 'u32' }] }
    },
    {
      name: 'SVMTokenReceiverUsage'
      type: {
        kind: 'enum'
        variants: [
          { name: 'DeriveAtaAndCreate' },
          { name: 'DeriveAtaDontCreate' },
          { name: 'UseAsIs' },
        ]
      }
    },
    {
      name: 'ScheduleGroupCcvsParams'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'remoteChainSelector'
            docs: [
              "`None`: the default (the group's, or the named policy's), written into every chain record",
              "that follows it for `SECURITY` (as remaining accounts: all the group's chain records; for a",
              'named policy, the `Policy` account first, then all its chain records). `Some`: that chain',
              'record only (the one remaining account), which then stops following the default.',
            ]
            type: { option: 'u64' }
          },
          {
            name: 'policyId'
            docs: [
              "`None`: the group's own security policy. `Some`: the group's named policy with this id,",
              'which must carry `SECURITY`.',
            ]
            type: { option: 'u32' }
          },
          { name: 'outbound'; type: { vec: 'publicKey' } },
          { name: 'inbound'; type: { vec: 'publicKey' } },
          {
            name: 'activatesAt'
            docs: ['Must be at least `Group.min_ccv_activation_delay` seconds from now.']
            type: 'i64'
          },
        ]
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
            name: 'reservedCcvMode'
            docs: [
              'Reserved, always 0. Laid out since 2a for a "live" CCV mode (reading the record from the',
              "router's pool extras), which is out of scope: kept as a byte so records already written on",
              'Devnet decode unchanged.',
            ]
            type: 'u8'
          },
          { name: 'allowDroppingDefaultCcvs'; type: 'bool' },
          { name: 'hook'; type: { option: { defined: 'HookConfig' } } },
        ]
      }
    },
    {
      name: 'SetAllowDroppingDefaultCcvsParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: { option: 'u64' } },
          { name: 'policyId'; type: { option: 'u32' } },
          { name: 'allow'; type: 'bool' },
        ]
      }
    },
    {
      name: 'SetChainConfigOverrideRateLimitParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'mint'; type: 'publicKey' },
          { name: 'overrideType'; type: { defined: 'PoolChainConfigOverrideType' } },
          { name: 'inbound'; type: { defined: 'RateLimitConfig' } },
          { name: 'outbound'; type: { defined: 'RateLimitConfig' } },
        ]
      }
    },
    {
      name: 'SetChainConfigV2Params'
      type: {
        kind: 'struct'
        fields: [
          { name: 'mint'; type: 'publicKey' },
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'allowedFinalityConfig'
            docs: [
              'Allowed finality policy for outbound (lock_or_burn) transfers on this lane.',
              '`WAIT_FOR_FINALITY` (zero) permits only full-finality transfers.',
            ]
            type: { defined: 'FinalityConfig' }
          },
          { name: 'tokenTransferFeeConfig'; type: { defined: 'TokenTransferFeeConfig' } },
          { name: 'ccvConfig'; type: { defined: 'CCVConfig' } },
        ]
      }
    },
    {
      name: 'SetGroupChainLanesParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'mode'; type: { defined: 'GroupLaneMode' } },
          {
            name: 'drivenLanesPaused'
            docs: [
              "Pause the chain's group-driven lanes (both directions). Required when enabling from `Off`.",
            ]
            type: 'bool'
          },
          {
            name: 'bitmapWrite'
            docs: ['Applied first: a raw overwrite of the subset bitmap (bulk changes).']
            type: { option: { defined: 'SubsetBitmapWrite' } }
          },
          {
            name: 'remove'
            docs: ['Member indices removed from the subset, then those added.']
            type: { vec: 'u32' }
          },
          { name: 'add'; type: { vec: 'u32' } },
        ]
      }
    },
    {
      name: 'SetGroupChainPauseParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'pausedOutbound'; type: 'bool' },
          { name: 'pausedInbound'; type: 'bool' },
        ]
      }
    },
    {
      name: 'SetGroupChainPolicyParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'section'
            docs: ['Written to the chain record, which stops following the default for that class.']
            type: { defined: 'PolicySection' }
          },
        ]
      }
    },
    {
      name: 'SetGroupDefaultParams'
      type: { kind: 'struct'; fields: [{ name: 'section'; type: { defined: 'PolicySection' } }] }
    },
    {
      name: 'SetGroupPauseParams'
      type: { kind: 'struct'; fields: [{ name: 'paused'; type: 'bool' }] }
    },
    {
      name: 'SetGroupSettingsParams'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'maxBpsFee'
            docs: [
              "Can only be lowered, and not below a BPS fee any of the group's records charges. Lowering it",
              'takes every chain record (writable): each mirrors the cap, which the transfer path enforces',
              'on named FEE policies too.',
            ]
            type: 'u16'
          },
          { name: 'openMembership'; type: 'bool' },
          {
            name: 'minCcvActivationDelay'
            docs: [
              "Minimum notice, in seconds, for a scheduled CCV change (the owner's emergency activation",
              'is not bound by it). `None` leaves it, and any pending decrease, as they are.',
            ]
            type: { option: 'u64' }
          },
          {
            name: 'hookLookupTable'
            docs: [
              "The group's hook lookup table (`Group.hook_lookup_table`); `None` leaves it,",
              '`Some(Pubkey::default())` clears it. Any other table must be an active address lookup table,',
              'passed as the last remaining account (review 2e fixes R2); a frozen one (no authority) cannot',
              'be closed under the group.',
            ]
            type: { option: 'publicKey' }
          },
        ]
      }
    },
    {
      name: 'SetHookConfigParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: { option: 'u64' } },
          { name: 'policyId'; type: { option: 'u32' } },
          {
            name: 'allowlist'
            docs: ['An enabled allowlist of this group (passed as `allowlist`), or none.']
            type: { option: 'publicKey' }
          },
          {
            name: 'blocklist'
            docs: ['Any blocklist (passed as `blocklist`), or none.']
            type: { option: 'publicKey' }
          },
        ]
      }
    },
    {
      name: 'SetLanePauseParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'mint'; type: 'publicKey' },
          { name: 'pausedOutbound'; type: 'bool' },
          { name: 'pausedInbound'; type: 'bool' },
        ]
      }
    },
    {
      name: 'SetLanePoolDataParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'mint'; type: 'publicKey' },
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'poolDataFormat'
            docs: [
              'The pool data the lane sends while its CONNECTION class is inline: `Legacy32` toward',
              'standard pools, `Long` toward EVM MultiTokenPools.',
            ]
            type: { defined: 'PoolDataFormat' }
          },
          {
            name: 'uid'
            docs: [
              'Factory UID: sent as additional pool data with the long format, and required of inbound',
              'long pool data.',
            ]
            type: { option: { array: ['u8', 32] } }
          },
        ]
      }
    },
    {
      name: 'SetMemberLaneInlineParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'mint'; type: 'publicKey' },
          { name: 'remoteChainSelector'; type: 'u64' },
          { name: 'update'; type: { defined: 'MemberLaneInlineUpdate' } },
        ]
      }
    },
    {
      name: 'SetMemberRemoteTokensParams'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'rentReceiver'
            docs: ["`Some` replaces the members' rent receiver."]
            type: { option: 'publicKey' }
          },
          {
            name: 'members'
            docs: [
              "Replaces each member's remote tokens, in remaining-account order. Removing a chain is the",
              "token owner's opt-out of it: its lane can then be closed by anyone and is not re-created.",
            ]
            type: { vec: { defined: 'JoinGroupEntry' } }
          },
        ]
      }
    },
    {
      name: 'SetPolicyDefaultParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'policyId'; type: 'u32' },
          { name: 'section'; type: { defined: 'PolicySection' } },
        ]
      }
    },
    {
      name: 'SetPolicyEngineParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: { option: 'u64' } },
          { name: 'policyId'; type: { option: 'u32' } },
          { name: 'engine'; type: { option: { defined: 'PolicyEngineConfig' } } },
          {
            name: 'skipDetach'
            docs: [
              'Do not call `detach` on the engine being replaced (Solana cannot catch a failed CPI, so this',
              "is EVM's `setPolicyEngineAllowFailedDetach` as an explicit, evented choice).",
            ]
            type: 'bool'
          },
          {
            name: 'recordCount'
            docs: [
              "The leading remaining accounts that are the target's security records. After them, in any",
              "order: the group's hook authority, and the program and static accounts of the new engine",
              '(if any) and of the replaced one (unless `skip_detach`).',
            ]
            type: 'u8'
          },
        ]
      }
    },
    {
      name: 'SetPolicyRateLimitBucketParams'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'remoteChainSelector'
            docs: [
              "`None`: the default (of the group, or of the policy); `Some`: that chain's record.",
            ]
            type: { option: 'u64' }
          },
          {
            name: 'policyId'
            docs: ["`None`: the group's; `Some(id)`: the named policy `id`'s."]
            type: { option: 'u32' }
          },
          { name: 'direction'; type: { defined: 'MessageDirection' } },
          {
            name: 'fastFinality'
            docs: ['The FTF bucket of `direction` instead of its default bucket.']
            type: 'bool'
          },
          { name: 'config'; type: { defined: 'RateLimitConfig' } },
        ]
      }
    },
    {
      name: 'SetRateLimitDecimalsParams'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'policyId'
            docs: [
              "`None`: the group's records. `Some(id)`: the named policy `id` (it must carry RATE_LIMIT).",
            ]
            type: { option: 'u32' }
          },
          { name: 'step'; type: { defined: 'BindingStep' } },
        ]
      }
    },
    {
      name: 'SetTokenPauseParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'direction'; type: { defined: 'PauseDirection' } },
          { name: 'paused'; type: 'bool' },
        ]
      }
    },
    {
      name: 'State'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'config'; type: { defined: 'BaseConfig' } },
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
      name: 'SyncGroupCcvsParams'
      type: { kind: 'struct'; fields: [{ name: 'remoteChainSelector'; type: 'u64' }] }
    },
    {
      name: 'SyncPolicyCcvsParams'
      type: {
        kind: 'struct'
        fields: [{ name: 'policyId'; type: 'u32' }, { name: 'remoteChainSelector'; type: 'u64' }]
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
      name: 'TransferGroupOwnershipParams'
      type: { kind: 'struct'; fields: [{ name: 'proposedOwner'; type: 'publicKey' }] }
    },
    {
      name: 'TransferListAdminParams'
      type: { kind: 'struct'; fields: [{ name: 'proposedAdmin'; type: 'publicKey' }] }
    },
    {
      name: 'UnlinkLanesParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'recordCount'
            docs: [
              'The leading remaining accounts that are named policy chain records (writable): every record',
              'the lanes of the batch reference. Their references are released first (review 2d S1).',
            ]
            type: 'u8'
          },
        ]
      }
    },
    {
      name: 'base_token_pool::v1::CcipAccountMeta'
      type: {
        kind: 'struct'
        fields: [
          { name: 'pubkey'; type: 'publicKey' },
          { name: 'isSigner'; type: 'bool' },
          { name: 'isWritable'; type: 'bool' },
        ]
      }
    },
    {
      name: 'ccip_common::resolution::CcipAccountMeta'
      type: {
        kind: 'struct'
        fields: [
          { name: 'pubkey'; type: 'publicKey' },
          { name: 'isSigner'; type: 'bool' },
          { name: 'isWritable'; type: 'bool' },
        ]
      }
    },
  ]
  errors: [
    { code: 6000; name: 'InvalidMultisig'; msg: 'Invalid Multisig Mint' },
    { code: 6001; name: 'MintAuthorityAlreadySet'; msg: 'Mint Authority already set' },
    { code: 6002; name: 'FixedMintToken'; msg: 'Token with no Mint Authority' },
    { code: 6003; name: 'UnsupportedTokenProgram'; msg: 'Unsupported Token Program' },
    {
      code: 6004
      name: 'InvalidToken2022Multisig'
      msg: 'Invalid Multisig Account Data for Token 2022'
    },
    {
      code: 6005
      name: 'InvalidSPLTokenMultisig'
      msg: 'Invalid Multisig Account Data for SPL Token'
    },
    {
      code: 6006
      name: 'PoolSignerNotInMultisig'
      msg: 'Token Pool Signer PDA must be m times a signer of the Multisig'
    },
    {
      code: 6007
      name: 'MultisigMustHaveAtLeastTwoSigners'
      msg: 'Multisig must have at least 2 valid signers'
    },
    {
      code: 6008
      name: 'MultisigMustHaveMoreThanOneSigner'
      msg: 'Multisig must have more than one required signer'
    },
    { code: 6009; name: 'InvalidMultisigOwner'; msg: 'Multisig Owner must match Token Program ID' },
    {
      code: 6010
      name: 'InvalidMultisigThreshold'
      msg: 'Invalid multisig threshold: required signatures cannot exceed total signers'
    },
    {
      code: 6011
      name: 'InvalidMultisigThresholdTooHigh'
      msg: 'Invalid multisig m: required signatures cannot exceed the available for outside signers'
    },
  ]
}

export const IDL: BurnmintTokenPoolGroups = {
  version: '2.1.0',
  name: 'burnmint_token_pool',
  instructions: [
    {
      name: 'acceptGroupOwnership',
      docs: [
        'Accepts a pending group ownership transfer once the admin delay has passed. Roles and',
        'security state are kept.',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [],
    },
    {
      name: 'acceptListAdmin',
      docs: ['Accepts the admin role of an allowlist or blocklist (proposed admin).'],
      accounts: [
        { name: 'list', isMut: true, isSigner: false },
        {
          name: 'authority',
          isMut: false,
          isSigner: true,
          docs: [
            'The admin (transfer) or the proposed admin (accept), checked by the handler. For an',
            "allowlist, also its group's owner, who may always propose a new admin (review 2e S1).",
          ],
        },
        {
          name: 'group',
          isMut: false,
          isSigner: false,
          isOptional: true,
          docs: ["The allowlist's group, when its owner transfers the admin role."],
        },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [],
    },
    {
      name: 'acceptOwnership',
      docs: [
        'Accepts a pending ownership transfer, making the caller the new pool owner.',
        'Shared function signature used by all CCIP token pool programs.',
      ],
      accounts: [
        { name: 'state', isMut: true, isSigner: false },
        { name: 'mint', isMut: false, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
      ],
      args: [],
    },
    {
      name: 'activateGroupCcvsNow',
      docs: [
        'Emergency: activates a CCV set now (group owner). Unsynced lanes fail closed until synced.',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true, docs: ['Checked by the handler.'] },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'ActivateGroupCcvsNowParams' } }],
    },
    {
      name: 'addGroupChain',
      docs: ["Creates the group's record for a remote chain, following the group default."],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'groupChainPolicy', isMut: true, isSigner: false },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'AddGroupChainParams' } }],
    },
    {
      name: 'appendRemotePoolAddresses',
      docs: [
        'Appends additional remote pool addresses to an existing ChainConfig.',
        'Reallocates the PDA to accommodate the extra entries.',
      ],
      accounts: [
        { name: 'state', isMut: false, isSigner: false },
        { name: 'chainConfig', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
      ],
      args: [
        { name: 'remoteChainSelector', type: 'u64' },
        { name: 'mint', type: 'publicKey' },
        { name: 'addresses', type: { vec: { defined: 'RemoteAddress' } } },
      ],
    },
    {
      name: 'applyListUpdates',
      docs: [
        'Adds and removes entries of an allowlist or a blocklist (its admin; entry PDAs as',
        'remaining accounts).',
      ],
      accounts: [
        { name: 'list', isMut: true, isSigner: false },
        {
          name: 'admin',
          isMut: true,
          isSigner: true,
          docs: ["The list's admin; pays for new entries, receives their rent back."],
        },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'ApplyListUpdatesParams' } }],
    },
    {
      name: 'assignLanePolicies',
      docs: [
        'Assigns per-class sources (inline, group default, named policy) to linked lanes (batched).',
        'A lane moving RATE_LIMIT from inline to a record gets its governed FTF override, created',
        '(rent paid by the signer, donated as for `init_lane_ftf_buckets`: it then goes with the',
        "lane to the token owner or the member's rent receiver) or governed, and every bucket starts",
        "empty. A FEE or DestOverhead part moving to inline must be within the group's fee bounds.",
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupChainPolicy', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'AssignLanePoliciesParams' } }],
    },
    {
      name: 'bindGroupMember',
      docs: [
        'Increment 2h group 3 (G6): binds a member in its `State` tail and counts its hand-linked',
        'lanes (remaining accounts). The token owner, `CONFIG` or `TOKEN_MANAGER`; re-callable.',
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupMember', isMut: false, isSigner: false },
        { name: 'state', isMut: true, isSigner: false },
        { name: 'groupRegistry', isMut: true, isSigner: false },
        {
          name: 'authority',
          isMut: true,
          isSigner: true,
          docs: [
            'The token owner (`State.config.owner`), `CONFIG` or `TOKEN_MANAGER` (checked by the',
            'handler). Pays the rent of a new tail.',
          ],
        },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [],
    },
    {
      name: 'cancelGroupOwnershipTransfer',
      docs: [
        'Cancels a pending group ownership transfer or renounce (OpenZeppelin',
        '`cancelDefaultAdminTransfer`). Owner only.',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [],
    },
    {
      name: 'changeGroupAdminDelay',
      docs: [
        'Schedules an admin delay change (OpenZeppelin `changeDefaultAdminDelay`), or rolls a pending',
        'one back with `None` (`rollbackDefaultAdminDelay`). Owner only.',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'newDelay', type: { option: 'u64' } }],
    },
    {
      name: 'clearRecordLegacyPools',
      docs: [
        "Clears the legacy flags a record's remote pools still carry from 2g, after the group's",
        'cutover. `CONFIG`, `POLICY` or `REMOTE_POOL`.',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true, docs: ['Checked by the handler.'] },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'ClearRecordLegacyPoolsParams' } }],
    },
    {
      name: 'closeGroupLanes',
      docs: [
        'Closes group-driven lanes the group no longer enables (permissionless), or any of them by',
        'their token owner (batched).',
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupChainPolicy', isMut: true, isSigner: false },
        {
          name: 'groupRegistry',
          isMut: false,
          isSigner: false,
          docs: ['`set_group_chain_lanes` for the next member index.'],
        },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [
        { name: 'remoteChainSelector', type: 'u64' },
        { name: 'params', type: { defined: 'CloseGroupLanesParams' } },
      ],
    },
    {
      name: 'closeGroupMembers',
      docs: [
        'Closes memberships without group-driven lanes (batched; the token owner, or the group).',
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        {
          name: 'groupRegistry',
          isMut: true,
          isSigner: false,
          docs: ['join. Loaded and checked by the handlers.'],
        },
        {
          name: 'groupApprover',
          isMut: false,
          isSigner: true,
          isOptional: true,
          docs: [
            '`join_group` only: a `CONFIG` or `TOKEN_MANAGER` holder (EVM token registration), required',
            'unless the group has open membership.',
          ],
        },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [],
    },
    {
      name: 'closePolicy',
      docs: ['Closes a named policy with no chain records left.'],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'policy', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        {
          name: 'rentReceiver',
          isMut: true,
          isSigner: false,
          docs: [
            "The group owner receives the closed account's rent, whoever closes it (review 2d N8); the",
            'closing signer once the owner has renounced (2g B6).',
          ],
        },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'PolicyIdParams' } }],
    },
    {
      name: 'closePolicyChainRecord',
      docs: ['Closes a named policy chain record no lane references.'],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'policy', isMut: true, isSigner: false },
        { name: 'policyChainRecord', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        {
          name: 'rentReceiver',
          isMut: true,
          isSigner: false,
          docs: [
            "The group owner receives the closed account's rent, whoever closes it (review 2d N8); the",
            'closing signer once the owner has renounced (2g B6).',
          ],
        },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'PolicyChainParams' } }],
    },
    {
      name: 'configureAllowList',
      docs: [
        'Adds addresses to the allow-list and/or enables the allow-list check.',
        'When enabled, only listed addresses may send tokens through the pool.',
      ],
      accounts: [
        { name: 'state', isMut: true, isSigner: false },
        { name: 'mint', isMut: false, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
      ],
      args: [
        { name: 'add', type: { vec: 'publicKey' } },
        { name: 'enabled', type: 'bool' },
      ],
    },
    {
      name: 'createAllowlist',
      docs: [
        'Creates a sender allowlist of the group for the send hook (owner or security admin);',
        '`enabled` is fixed for its life.',
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'allowlist', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'CreateAllowlistParams' } }],
    },
    {
      name: 'createBlocklist',
      docs: ['Creates a shared blocklist with its own admin (anyone pays).'],
      accounts: [
        { name: 'blocklist', isMut: true, isSigner: false },
        { name: 'creator', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'CreateBlocklistParams' } }],
    },
    {
      name: 'createGroup',
      docs: [
        'Creates a token group at `[GROUP_SEED, group_id]`, owned by the signer. Lanes (mint × chain)',
        'of any pool of this program can then link to it and read connection, fee and rate-limit',
        'policies from it instead of their own fields.',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'CreateGroupParams' } }],
    },
    {
      name: 'createPolicy',
      docs: [
        'Creates a named policy of the group carrying the given classes (owner or policy admin).',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'policy', isMut: true, isSigner: false },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'CreatePolicyParams' } }],
    },
    {
      name: 'deleteChainConfig',
      docs: [
        'Closes and reclaims rent from a ChainConfig PDA.',
        'After this call no cross-chain messages can be sent to or from that chain.',
      ],
      accounts: [
        { name: 'state', isMut: false, isSigner: false },
        { name: 'chainConfig', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
      ],
      args: [
        { name: 'remoteChainSelector', type: 'u64' },
        { name: 'mint', type: 'publicKey' },
      ],
    },
    {
      name: 'deleteChainConfigOverride',
      docs: ['Closes and reclaims rent from a ChainConfigOverride PDA.'],
      accounts: [
        { name: 'state', isMut: false, isSigner: false },
        { name: 'chainConfigOverride', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'DeleteChainConfigOverrideParams' } }],
    },
    {
      name: 'deriveAccountsLockOrBurnTokens',
      docs: [
        'Called by the router via CPI during `DeriveAccountsCcipSend` to discover',
        'any extra accounts needed for the onramp token transfer.',
        'Burnmint pools have no additional account requirements beyond the',
        'standard token lookup table, so this returns an empty set.',
      ],
      accounts: [],
      args: [
        { name: 'stage', type: 'string' },
        { name: 'LockOrBurn', type: { defined: 'LockOrBurnInV1' } },
      ],
      returns: { defined: 'DeriveAccountsResponse' },
    },
    {
      name: 'deriveAccountsReleaseOrMintTokens',
      docs: [
        'Called by the offramp via CPI during `DeriveAccountsExecute` to discover',
        'any extra accounts needed for the offramp token transfer.',
        'Burnmint pools have no additional account requirements beyond the',
        'standard token lookup table, so this returns an empty set.',
      ],
      accounts: [],
      args: [
        { name: 'stage', type: 'string' },
        { name: 'ReleaseOrMint', type: { defined: 'ReleaseOrMintInV1' } },
      ],
      returns: { defined: 'DeriveAccountsResponse' },
    },
    {
      name: 'detachMemberLanes',
      docs: [
        'Increment 2h group 3 (G11): `CONFIG`, `TOKEN_MANAGER` or `CONNECTION` closes hand-linked',
        'lanes of the group on one chain.',
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupChainPolicy', isMut: true, isSigner: false },
        {
          name: 'authority',
          isMut: false,
          isSigner: true,
          docs: ['`CONFIG`, `TOKEN_MANAGER` or `CONNECTION` (checked by the handler).'],
        },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [
        { name: 'remoteChainSelector', type: 'u64' },
        { name: 'params', type: { defined: 'DetachMemberLanesParams' } },
      ],
    },
    {
      name: 'editChainConfigV2',
      accounts: [
        { name: 'state', isMut: false, isSigner: false },
        {
          name: 'chainConfigV2',
          isMut: true,
          isSigner: false,
          docs: [
            'Resized by the handler rather than by a `realloc` constraint: a lane linked to a group has a',
            'tail after this body, which the handler keeps (see `LaneConfigV2::store`).',
          ],
        },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetChainConfigV2Params' } }],
    },
    {
      name: 'editChainRemoteConfig',
      docs: [
        'Overwrites the remote config (token address and pool addresses) for an',
        'existing ChainConfig. Reallocates the PDA if the new config is larger.',
      ],
      accounts: [
        { name: 'state', isMut: false, isSigner: false },
        { name: 'chainConfig', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
      ],
      args: [
        { name: 'remoteChainSelector', type: 'u64' },
        { name: 'mint', type: 'publicKey' },
        { name: 'cfg', type: { defined: 'RemoteConfig' } },
      ],
    },
    {
      name: 'editPolicyChainRecord',
      docs: [
        "Sets one class of a named policy chain record (the class's admin; FEE by the fee admin).",
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'policy', isMut: false, isSigner: false },
        { name: 'policyChainRecord', isMut: true, isSigner: false },
        {
          name: 'authority',
          isMut: false,
          isSigner: true,
          docs: [
            '`CONFIG`, `POLICY`, or the type roles of the fields the write changes (checked by the',
            'handler).',
          ],
        },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'EditPolicyChainRecordParams' } }],
    },
    {
      name: 'getPoolFee',
      docs: ['Returns the fee receipt for a token transfer.'],
      accounts: [
        { name: 'state', isMut: false, isSigner: false },
        { name: 'chainConfig', isMut: false, isSigner: false },
        {
          name: 'chainConfigV2',
          isMut: false,
          isSigner: false,
          docs: ['May or may not be initialized'],
        },
      ],
      args: [{ name: 'getFeeIn', type: { defined: 'GetFeeParams' } }],
      returns: { defined: 'GetFeeResult' },
    },
    {
      name: 'getRequiredCcvs',
      docs: [
        'This implementation returns base CCVs for all transfers, and includes additional CCVs when the transfer amount is above the configured threshold.',
      ],
      accounts: [
        { name: 'state', isMut: false, isSigner: false },
        { name: 'chainConfig', isMut: false, isSigner: false },
        {
          name: 'chainConfigV2',
          isMut: false,
          isSigner: false,
          docs: ['When initialized (owner == this program)'],
        },
      ],
      args: [{ name: 'getRequiredCcvsIn', type: { defined: 'GetRequiredCCVsIn' } }],
      returns: { defined: 'GetRequiredCCVsOut' },
    },
    {
      name: 'grantRole',
      docs: [
        'Grants a group role (EVM `PoolConfigManager` role names). Owner (`DEFAULT_ADMIN_ROLE`) only.',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'GroupRoleParams' } }],
    },
    {
      name: 'inheritGroupDefault',
      docs: ['Makes one chain record follow the group default again for one class.'],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupChainPolicy', isMut: true, isSigner: false },
        {
          name: 'authority',
          isMut: false,
          isSigner: true,
          docs: [
            'Following the default again moves every field of the type: `CONFIG`, `POLICY`, or the',
            "type's role.",
          ],
        },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'InheritGroupDefaultParams' } }],
    },
    {
      name: 'initChainConfigOverride',
      docs: [
        'Initializes a ChainConfigOverride PDA for the given remote chain and override type.',
        'Used to set separate rate limit buckets (e.g. for faster-than-finality transfers).',
      ],
      accounts: [
        { name: 'state', isMut: false, isSigner: false },
        { name: 'chainConfigOverride', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'InitChainConfigOverrideParams' } }],
    },
    {
      name: 'initChainConfigV2',
      accounts: [
        { name: 'state', isMut: false, isSigner: false },
        { name: 'chainConfigV2', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        {
          name: 'mint',
          isMut: false,
          isSigner: false,
          docs: [
            "The token this pool wraps. Needed to create the fee vault ATA the lane's in-token BPS fee",
            'accrues into.',
          ],
        },
        { name: 'feeVault', isMut: false, isSigner: false },
        {
          name: 'feeVaultTokenAccount',
          isMut: true,
          isSigner: false,
          docs: [
            "The fee vault's ATA for the pool's own mint, where `lock_or_burn_tokens_v2` accrues the",
            'in-token BPS fee. Created here so that configuring a',
            'lane and being able to collect (and withdraw) its BPS fee are the same operation.',
          ],
        },
        { name: 'tokenProgram', isMut: false, isSigner: false },
        { name: 'associatedTokenProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetChainConfigV2Params' } }],
    },
    {
      name: 'initChainRemoteConfig',
      docs: [
        'Initializes a ChainConfig PDA for the given remote chain.',
        'Must be called before any cross-chain messages can be sent to or from',
        'that chain. Remote pool addresses are added separately via',
        'append_remote_pool_addresses.',
      ],
      accounts: [
        { name: 'state', isMut: false, isSigner: false },
        { name: 'chainConfig', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
      ],
      args: [
        { name: 'remoteChainSelector', type: 'u64' },
        { name: 'mint', type: 'publicKey' },
        { name: 'cfg', type: { defined: 'RemoteConfig' } },
      ],
    },
    {
      name: 'initGlobalConfig',
      docs: [
        'Initializes the program-level PoolConfig PDA.',
        "Must be called once by the program's upgrade authority before any",
        'token pool can be created.',
      ],
      accounts: [
        { name: 'config', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
        { name: 'programData', isMut: false, isSigner: false },
      ],
      args: [
        { name: 'routerAddress', type: 'publicKey' },
        { name: 'rmnAddress', type: 'publicKey' },
      ],
    },
    {
      name: 'initGroupLanes',
      docs: ['Creates new lanes of one chain directly in a group (batched).'],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupChainPolicy', isMut: true, isSigner: false },
        {
          name: 'groupApprover',
          isMut: false,
          isSigner: true,
          isOptional: true,
          docs: [
            'A `CONFIG` or `TOKEN_MANAGER` holder approving the lanes (EVM token registration),',
            'required unless the group has open membership.',
          ],
        },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'InitGroupLanesParams' } }],
    },
    {
      name: 'initLaneFtfBuckets',
      docs: [
        'Gives linked lanes whose RATE_LIMIT comes from a record their group-governed FTF override,',
        'created empty when missing (G1 repair; batched, permissionless, the payer pays the rent).',
        'A standard override already there is governed and emptied; a governed one is skipped.',
        'Upgrade runbook: run it, then `reset_lane_buckets`, for every such lane before',
        '`migrate_lanes` or the cutover (a revision-1 lane without the override refuses FTF',
        'transfers under an enabled record FTF limit, `FtfRateLimitBucketMissing`).',
        'Rent: the payer donates it. The override belongs to the lane, not to the payer: it stays',
        "with the token owner after an unlink, and `close_group_lanes` refunds a group-driven lane's",
        "override to the member's rent receiver (only an override `materialize_group_lanes` created",
        "is refunded to the lane's payer).",
      ],
      accounts: [
        { name: 'payer', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'remoteChainSelector', type: 'u64' }],
    },
    {
      name: 'initPolicyChainRecord',
      docs: [
        "Creates a named policy's record for a chain of the group (a copy of the policy default).",
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'policy', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'policyChainRecord', isMut: true, isSigner: false },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'PolicyChainParams' } }],
    },
    {
      name: 'initialize',
      docs: [
        'Creates a new per-mint State PDA for the given mint.',
        'The upgrade authority (or a mint authority when self-serve is enabled)',
        'becomes the pool owner.',
      ],
      accounts: [
        { name: 'state', isMut: true, isSigner: false },
        { name: 'mint', isMut: false, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
        { name: 'programData', isMut: false, isSigner: false },
        { name: 'config', isMut: false, isSigner: false },
      ],
      args: [],
    },
    {
      name: 'initializeByMultisig',
      docs: [
        'Creates a new per-mint State PDA for the given mint via a mint authority multisig signer.',
        'Self-serve must be enabled. Only 1-of-N multisigs are supported.',
      ],
      accounts: [
        { name: 'state', isMut: true, isSigner: false },
        { name: 'mint', isMut: false, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
        { name: 'programData', isMut: false, isSigner: false },
        { name: 'config', isMut: false, isSigner: false },
        {
          name: 'mintAuthorityMultisig',
          isMut: false,
          isSigner: false,
          docs: ['Only 1-of-N SPL Token multisigs are supported here.'],
        },
      ],
      args: [],
    },
    {
      name: 'joinGroup',
      docs: [
        'Tokens join a group once (batched; pool owner, plus the group owner unless open), with the',
        'remote tokens their group-driven lanes are created with.',
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        {
          name: 'groupRegistry',
          isMut: true,
          isSigner: false,
          docs: ['join. Loaded and checked by the handlers.'],
        },
        {
          name: 'groupApprover',
          isMut: false,
          isSigner: true,
          isOptional: true,
          docs: [
            '`join_group` only: a `CONFIG` or `TOKEN_MANAGER` holder (EVM token registration), required',
            'unless the group has open membership.',
          ],
        },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'JoinGroupParams' } }],
    },
    {
      name: 'linkLanes',
      docs: ['Links existing lanes of one chain to a group in place (batched).'],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupChainPolicy', isMut: true, isSigner: false },
        {
          name: 'groupApprover',
          isMut: false,
          isSigner: true,
          isOptional: true,
          docs: [
            'A `CONFIG` or `TOKEN_MANAGER` holder approving the lanes (EVM token registration),',
            'required unless the group has open membership.',
          ],
        },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'LinkLanesParams' } }],
    },
    {
      name: 'lockOrBurnTokens',
      docs: [
        "Burns tokens from the sender's account as part of an outbound",
        'cross-chain transfer. Called by the router via CPI after the onramp',
        'has validated the message.',
      ],
      accounts: [
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'state', isMut: false, isSigner: false },
        { name: 'tokenProgram', isMut: false, isSigner: false },
        { name: 'mint', isMut: true, isSigner: false },
        { name: 'poolSigner', isMut: false, isSigner: false },
        { name: 'poolTokenAccount', isMut: true, isSigner: false },
        { name: 'rmnRemote', isMut: false, isSigner: false },
        { name: 'rmnRemoteCurses', isMut: false, isSigner: false },
        { name: 'rmnRemoteConfig', isMut: false, isSigner: false },
        { name: 'chainConfig', isMut: true, isSigner: false },
      ],
      args: [{ name: 'lockOrBurn', type: { defined: 'LockOrBurnInV1' } }],
      returns: { defined: 'LockOrBurnOutV1' },
    },
    {
      name: 'lockOrBurnTokensV2',
      docs: ['Burns tokens from the pool as part of an outbound cross-chain transfer (V2).'],
      accounts: [
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'state', isMut: false, isSigner: false },
        { name: 'tokenProgram', isMut: false, isSigner: false },
        { name: 'mint', isMut: true, isSigner: false },
        { name: 'poolSigner', isMut: false, isSigner: false },
        { name: 'poolTokenAccount', isMut: true, isSigner: false },
        { name: 'chainConfig', isMut: true, isSigner: false },
        {
          name: 'chainConfigV2',
          isMut: false,
          isSigner: false,
          docs: ['May or may not be initialized'],
        },
        {
          name: 'chainConfigOverride',
          isMut: true,
          isSigner: false,
          docs: [
            'When initialized (owner == this program), its rate limit buckets',
            'override the default ones for faster-than-finality transfers.',
          ],
        },
        {
          name: 'feeVaultTokenAccount',
          isMut: true,
          isSigner: false,
          docs: [
            'token-pool receipt fees into. In-token BPS fees accrue here until the owner withdraws them',
            'with `withdraw_fee_tokens`. The vault PDA is derived inline rather than passed in: it holds',
            'no data and never signs here, and every account this instruction takes costs 32 bytes of a',
            '`ccip_send` transaction that is already close to the size limit.',
          ],
        },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'lockOrBurn', type: { defined: 'LockOrBurnInV2' } }],
      returns: { defined: 'LockOrBurnOutV2' },
    },
    {
      name: 'materializeGroupLanes',
      docs: [
        'Creates the group-driven lanes the group enables (batched, permissionless). Remaining',
        "accounts per lane: `GroupMember`, the mint's pool `State` (read only), `ChainConfig`,",
        '`ChainConfigV2`.',
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupChainPolicy', isMut: true, isSigner: false },
        {
          name: 'groupRegistry',
          isMut: false,
          isSigner: false,
          docs: ['`set_group_chain_lanes` for the next member index.'],
        },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'remoteChainSelector', type: 'u64' }],
    },
    {
      name: 'migrateGroup',
      docs: [
        'Migrates a 2a-2f group to the 2g role table in place (permissionless; the payer pays the',
        "role table's rent).",
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false, docs: ['handler.'] },
        { name: 'payer', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [],
    },
    {
      name: 'migrateLanes',
      docs: [
        'Converts linked lanes of one chain to the 2h lane format (tail revision 1), keeping every',
        'receive outcome and the send format (§3.5; a lane on a record with no pools is refused).',
        'Permissionless; the payer pays the growth.',
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupChainPolicy', isMut: true, isSigner: false },
        { name: 'payer', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'MigrateLanesParams' } }],
    },
    {
      name: 'migrateRecords',
      docs: [
        "Migrates the group's chain records, or a named policy and its chain records, to the 2h",
        'format (version 2) in place. Permissionless; writers refuse version-1 records.',
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'MigrateRecordsParams' } }],
    },
    {
      name: 'nestedResolveAccountsStart',
      docs: [
        'Resolves the accounts needed for V2 lock_or_burn or release_or_mint',
        'instructions based on the instruction discriminator.',
      ],
      accounts: [{ name: 'state', isMut: false, isSigner: false }],
      args: [{ name: 'params', type: { defined: 'NestedResolveAccountsParams' } }],
      returns: { defined: 'NestedResolveAccountsResponse' },
    },
    {
      name: 'observeChainConfig',
      docs: [
        "Returns a pool's configuration for a single remote chain, for observability consumers.",
        'Rate limiter buckets are reported as of now, i.e. including the refill accrued since the',
        'last transfer.',
        '',
        'Permissionless and read-only: meant to be executed through `simulateTransaction`. Fails if',
        'the lane has no chain config, which callers can read as "not configured".',
      ],
      accounts: [{ name: 'chainConfig', isMut: false, isSigner: false }],
      args: [
        { name: 'remoteChainSelector', type: 'u64' },
        { name: 'mint', type: 'publicKey' },
      ],
      returns: { defined: 'PoolChainConfigObservation' },
    },
    {
      name: 'observeChainConfigOverride',
      docs: [
        "Returns a pool's rate limit override for a single remote chain and override type, for",
        'observability consumers. Rate limiter buckets are reported as of now, i.e. including the',
        'refill accrued since the last transfer.',
        '',
        'Permissionless and read-only: meant to be executed through `simulateTransaction`. Fails if',
        'the lane has no override of that type, which callers can read as "not overridden".',
      ],
      accounts: [{ name: 'chainConfigOverride', isMut: false, isSigner: false }],
      args: [
        { name: 'remoteChainSelector', type: 'u64' },
        { name: 'mint', type: 'publicKey' },
        { name: 'overrideType', type: { defined: 'PoolChainConfigOverrideType' } },
      ],
      returns: { defined: 'PoolChainConfigOverrideObservation' },
    },
    {
      name: 'observeChainConfigV2',
      docs: [
        "Returns a pool's CCIP 2.0 CCV configuration for a single remote chain, for observability",
        'consumers.',
        '',
        'Permissionless and read-only: meant to be executed through `simulateTransaction`. Fails if',
        'the lane has no CCV config, which callers can read as "not configured".',
      ],
      accounts: [{ name: 'chainConfigV2', isMut: false, isSigner: false }],
      args: [
        { name: 'remoteChainSelector', type: 'u64' },
        { name: 'mint', type: 'publicKey' },
      ],
      returns: { defined: 'PoolChainConfigV2Observation' },
    },
    {
      name: 'observeGroup',
      docs: ["Returns a group's root (owner, roles, settings, chains). Read-only."],
      accounts: [{ name: 'group', isMut: false, isSigner: false }],
      args: [],
      returns: { defined: 'GroupObservation' },
    },
    {
      name: 'observeGroupChainPolicy',
      docs: ['Returns a group chain record. Read-only.'],
      accounts: [{ name: 'groupChainPolicy', isMut: false, isSigner: false }],
      args: [],
      returns: { defined: 'GroupChainPolicyObservation' },
    },
    {
      name: 'observeGroupRole',
      docs: ['Returns the holders of one group role. Read-only.'],
      accounts: [{ name: 'group', isMut: false, isSigner: false }],
      args: [{ name: 'params', type: { defined: 'ObserveGroupRoleParams' } }],
      returns: { vec: 'publicKey' },
    },
    {
      name: 'observeHooks',
      docs: [
        "Returns a security section's hooks, its lists' admins and the group's hook authority",
        "(a `Group`, `Policy` or chain record, or a lane's `ChainConfigV2` for its inline hooks; the",
        'lists as optional remaining accounts). Read-only.',
      ],
      accounts: [
        {
          name: 'record',
          isMut: false,
          isSigner: false,
          docs: [
            "lane's `ChainConfigV2` (its inline SECURITY hooks, G3), told apart by its discriminator.",
          ],
        },
      ],
      args: [],
      returns: { defined: 'HookObservation' },
    },
    {
      name: 'observeLaneGroup',
      docs: [
        "Returns a lane's effective group configuration (the group chain record as remaining account",
        'when linked, then its named policy records): sources per type, trust, legacy flags, inline',
        'hooks, the token pause, the decimals binding and the cutover. Read-only.',
      ],
      accounts: [
        { name: 'chainConfig', isMut: false, isSigner: false },
        { name: 'chainConfigV2', isMut: false, isSigner: false },
        { name: 'chainConfigOverride', isMut: false, isSigner: false },
        {
          name: 'state',
          isMut: false,
          isSigner: false,
          docs: ["The mint's pool `State`: its decimals and its token pause tail (G9)."],
        },
      ],
      args: [{ name: 'params', type: { defined: 'ObserveLaneGroupParams' } }],
      returns: { defined: 'LaneGroupObservation' },
    },
    {
      name: 'observeState',
      docs: [
        "Returns a pool's per-mint configuration, for observability consumers.",
        '',
        'Permissionless and read-only: meant to be executed through `simulateTransaction`. The',
        'allow list is reported as a count only.',
      ],
      accounts: [{ name: 'state', isMut: false, isSigner: false }],
      args: [{ name: 'mint', type: 'publicKey' }],
      returns: { defined: 'PoolStateObservation' },
    },
    {
      name: 'releaseOrMintTokens',
      docs: [
        "Mints tokens to the receiver's account as part of an inbound",
        'cross-chain transfer. Called by the offramp via CPI after the',
        'message has been verified and committed.',
      ],
      accounts: [
        { name: 'authority', isMut: false, isSigner: true },
        {
          name: 'offrampProgram',
          isMut: false,
          isSigner: false,
          docs: [
            'CHECK offramp program: exists only to derive the allowed offramp PDA',
            'and the authority PDA.',
          ],
        },
        {
          name: 'allowedOfframp',
          isMut: false,
          isSigner: false,
          docs: [
            'CHECK PDA of the router program verifying the signer is an allowed offramp.',
            "If PDA does not exist, the router doesn't allow this offramp",
          ],
        },
        { name: 'state', isMut: false, isSigner: false },
        { name: 'tokenProgram', isMut: false, isSigner: false },
        { name: 'mint', isMut: true, isSigner: false },
        { name: 'poolSigner', isMut: false, isSigner: false },
        { name: 'poolTokenAccount', isMut: true, isSigner: false },
        { name: 'chainConfig', isMut: true, isSigner: false },
        { name: 'rmnRemote', isMut: false, isSigner: false },
        { name: 'rmnRemoteCurses', isMut: false, isSigner: false },
        { name: 'rmnRemoteConfig', isMut: false, isSigner: false },
        { name: 'receiverTokenAccount', isMut: true, isSigner: false },
      ],
      args: [{ name: 'releaseOrMint', type: { defined: 'ReleaseOrMintInV1' } }],
      returns: { defined: 'ReleaseOrMintOutV1' },
    },
    {
      name: 'releaseOrMintTokensV2',
      docs: ['Mints tokens to the receiver as part of an inbound cross-chain transfer (V2).'],
      accounts: [
        { name: 'authority', isMut: false, isSigner: true },
        {
          name: 'offrampProgram',
          isMut: false,
          isSigner: false,
          docs: [
            'CHECK offramp program: exists only to derive the allowed offramp PDA',
            'and the authority PDA.',
          ],
        },
        {
          name: 'allowedOfframp',
          isMut: false,
          isSigner: false,
          docs: [
            'CHECK PDA of the router program verifying the signer is an allowed offramp.',
            "If PDA does not exist, the router doesn't allow this offramp",
          ],
        },
        { name: 'state', isMut: false, isSigner: false },
        { name: 'tokenProgram', isMut: false, isSigner: false },
        { name: 'mint', isMut: true, isSigner: false },
        { name: 'poolSigner', isMut: false, isSigner: false },
        { name: 'poolTokenAccount', isMut: true, isSigner: false },
        { name: 'chainConfig', isMut: true, isSigner: false },
        {
          name: 'chainConfigOverride',
          isMut: true,
          isSigner: false,
          docs: [
            'When initialized (owner == this program), its rate limit buckets',
            'override the default ones for faster-than-finality transfers.',
          ],
        },
        { name: 'receiverTokenAccount', isMut: true, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'releaseOrMint', type: { defined: 'ReleaseOrMintInV2' } }],
      returns: { defined: 'ReleaseOrMintOutV2' },
    },
    {
      name: 'removeFromAllowList',
      docs: ['Removes addresses from the allow-list.'],
      accounts: [
        { name: 'state', isMut: true, isSigner: false },
        { name: 'mint', isMut: false, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
      ],
      args: [{ name: 'remove', type: { vec: 'publicKey' } }],
    },
    {
      name: 'removeGroupChain',
      docs: ['Closes a group chain record that no lane uses.'],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'groupChainPolicy', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        {
          name: 'rentReceiver',
          isMut: true,
          isSigner: false,
          docs: [
            "The group owner receives the closed account's rent, whoever closes it (review 2d N8); the",
            'closing signer once the owner has renounced (2g B6).',
          ],
        },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'RemoveGroupChainParams' } }],
    },
    {
      name: 'renounceGroupOwnership',
      docs: [
        'Completes a renounce scheduled by `transfer_group_ownership(Pubkey::default())`, after the',
        'admin delay (OpenZeppelin `renounceRole(DEFAULT_ADMIN_ROLE)`). Owner only.',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [],
    },
    {
      name: 'renounceRole',
      docs: ['Gives up a group role the signer holds.'],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true, docs: ['Checked by the handler.'] },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'RenounceGroupRoleParams' } }],
    },
    {
      name: 'resetLaneBuckets',
      docs: ["Refills member lanes' buckets to the group's capacities (batched)."],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupChainPolicy', isMut: false, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'ResetLaneBucketsParams' } }],
    },
    {
      name: 'resetPolicySecurity',
      docs: [
        "After an ownership change, resets a named policy's SECURITY (owner only; the `Policy` and all",
        'its records as remaining accounts).',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true, docs: ['Checked by the handler.'] },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'ResetPolicySecurityParams' } }],
    },
    {
      name: 'revokeRole',
      docs: ['Revokes a group role. Owner only.'],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'GroupRoleParams' } }],
    },
    {
      name: 'scheduleGroupCcvs',
      docs: [
        'Schedules a CCV set on the group default or one chain record (security admin; at least',
        '`min_ccv_activation_delay` ahead). Non-empty lists keep INCLUDE_DEFAULT_CCVS unless the',
        'owner allowed dropping the defaults.',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true, docs: ['Checked by the handler.'] },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'ScheduleGroupCcvsParams' } }],
    },
    {
      name: 'setAllowDroppingDefaultCcvs',
      docs: ["Lets a security record's CCV lists leave out the lane defaults (group owner)."],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true, docs: ['Checked by the handler.'] },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetAllowDroppingDefaultCcvsParams' } }],
    },
    {
      name: 'setChainConfigOverrideRateLimit',
      docs: [
        'Updates the rate limits on a ChainConfigOverride PDA.',
        'Callable by the pool owner or the rate-limit admin.',
      ],
      accounts: [
        { name: 'state', isMut: false, isSigner: false },
        { name: 'chainConfigOverride', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetChainConfigOverrideRateLimitParams' } }],
    },
    {
      name: 'setChainRateLimit',
      docs: [
        'Updates the inbound and outbound rate limits for a specific remote chain.',
        'Callable by either the pool owner or the rate-limit admin.',
      ],
      accounts: [
        { name: 'state', isMut: false, isSigner: false },
        { name: 'chainConfig', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
      ],
      args: [
        { name: 'remoteChainSelector', type: 'u64' },
        { name: 'mint', type: 'publicKey' },
        { name: 'inbound', type: { defined: 'RateLimitConfig' } },
        { name: 'outbound', type: { defined: 'RateLimitConfig' } },
      ],
    },
    {
      name: 'setGroupChainLanes',
      docs: ["Enables a chain's group-driven lanes for every member or a subset, in one write."],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupChainPolicy', isMut: true, isSigner: false },
        {
          name: 'groupRegistry',
          isMut: false,
          isSigner: false,
          docs: ['`set_group_chain_lanes` for the next member index.'],
        },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [
        { name: 'remoteChainSelector', type: 'u64' },
        { name: 'params', type: { defined: 'SetGroupChainLanesParams' } },
      ],
    },
    {
      name: 'setGroupChainPause',
      docs: ['Pauses or unpauses, per direction, every member lane of the group on one chain.'],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        {
          name: 'groupChainPolicy',
          isMut: true,
          isSigner: false,
          docs: ['Version 1 or 2: only the pause flags are written (N2).'],
        },
        {
          name: 'authority',
          isMut: false,
          isSigner: true,
          docs: [
            'The owner or `PAUSER` sets, the owner or `UNPAUSER` clears: checked by the handler.',
          ],
        },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetGroupChainPauseParams' } }],
    },
    {
      name: 'setGroupChainPolicy',
      docs: ['Sets one policy class of one chain record explicitly.'],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupChainPolicy', isMut: true, isSigner: false },
        {
          name: 'authority',
          isMut: false,
          isSigner: true,
          docs: [
            '`CONFIG`, `POLICY`, or the type roles of the fields the write changes (checked by the',
            'handler against the record).',
          ],
        },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetGroupChainPolicyParams' } }],
    },
    {
      name: 'setGroupDefault',
      docs: [
        'Sets one class of the group default and writes it into every chain record that follows the',
        'default (all chain records as remaining accounts).',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true, docs: ['Checked by the handler.'] },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetGroupDefaultParams' } }],
    },
    {
      name: 'setGroupFeeRecipient',
      docs: [
        "Sets the group fee recipient (a leaving member's fee vault balance goes to it).",
        '`FEE_COLLECTOR` only.',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true, docs: ['Checked by the handler.'] },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'feeRecipient', type: 'publicKey' }],
    },
    {
      name: 'setGroupFeeTokens',
      docs: [
        "Increment 2h group 3 (G6): the group's fee tokens, swept at every leave besides the mint",
        '(`FEE_COLLECTOR`, at most 4 safe mints, passed as remaining accounts in list order).',
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupRegistry', isMut: true, isSigner: false },
        {
          name: 'authority',
          isMut: true,
          isSigner: true,
          docs: ["`FEE_COLLECTOR` (checked by the handler); pays the registry's growth."],
        },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'feeTokens', type: { vec: 'publicKey' } }],
    },
    {
      name: 'setGroupPause',
      docs: [
        'Pauses or unpauses every member lane of the group (all chain records as remaining accounts).',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetGroupPauseParams' } }],
    },
    {
      name: 'setGroupSettings',
      docs: [
        "Updates open membership and lowers the group's maximum BPS fee (all chain records as",
        'remaining accounts when lowering). Owner only.',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetGroupSettingsParams' } }],
    },
    {
      name: 'setHookConfig',
      docs: ["Sets a security section's allowlist and blocklist hooks."],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        {
          name: 'authority',
          isMut: false,
          isSigner: true,
          docs: [
            '`CONFIG`, `POLICY` or `SECURITY`; or the owner, for the blocklist only (checked by the',
            'handler).',
          ],
        },
        { name: 'allowlist', isMut: false, isSigner: false, isOptional: true },
        { name: 'blocklist', isMut: false, isSigner: false, isOptional: true },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetHookConfigParams' } }],
    },
    {
      name: 'setLanePause',
      docs: [
        'Pauses or unpauses, per direction, lanes of one mint (their `ChainConfigV2` accounts as',
        'remaining accounts).',
      ],
      accounts: [
        {
          name: 'state',
          isMut: false,
          isSigner: false,
          docs: [
            '`State` keeps no bump, so its address is bound through its mint: only `initialize` creates',
            '`State` accounts, at `[POOL_STATE_SEED, mint]`.',
          ],
        },
        { name: 'group', isMut: false, isSigner: false },
        {
          name: 'authority',
          isMut: true,
          isSigner: true,
          docs: [
            'Setting a flag needs the group owner or `PAUSER`, clearing one the group owner or',
            "`UNPAUSER` (checked per lane in the handler). The lane's token owner has no pause power on a",
            'linked lane (increment 2g, EVM parity: no token-admin pause); it can always unlink.',
          ],
        },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetLanePauseParams' } }],
    },
    {
      name: 'setLanePoolData',
      docs: [
        "Sets a lane's own pool-data format and factory UID, used while its CONNECTION class is",
        'inline (the group chain record as remaining account when linked). Lane owner only.',
      ],
      accounts: [
        {
          name: 'state',
          isMut: false,
          isSigner: false,
          docs: [
            '`State` keeps no bump, so its address is bound through its mint: only `initialize` creates',
            '`State` accounts, at `[POOL_STATE_SEED, mint]`.',
          ],
        },
        {
          name: 'chainConfigV2',
          isMut: true,
          isSigner: false,
          docs: ['Resized by the handler, which keeps the body (see `LaneConfigV2::store`).'],
        },
        {
          name: 'chainConfig',
          isMut: true,
          isSigner: false,
          docs: [
            '`LANE_EXTENDED_MARKER`). Loaded and checked at its PDA by the handler (it keeps no bump).',
          ],
        },
        {
          name: 'group',
          isMut: false,
          isSigner: false,
          isOptional: true,
          docs: [
            "The lane's group, when the lane is linked (increment 2g): its roles authorize the write.",
          ],
        },
        {
          name: 'authority',
          isMut: true,
          isSigner: true,
          docs: [
            'An unlinked lane: its token owner (`State.owner`). A linked lane: `CONFIG` or',
            '`TOKEN_MANAGER` for the UID (EVM token profile), or `REMOTE_POOL` for the format (EVM',
            '`useLegacyPoolDataOnSend`); checked by the handler.',
          ],
        },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetLanePoolDataParams' } }],
    },
    {
      name: 'setMemberLaneInline',
      docs: [
        'Writes one inline record of a lane linked to the group: `CONFIG`, `TOKEN_MANAGER` or the',
        'type role of the fields it changes.',
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'chainConfig', isMut: true, isSigner: false },
        { name: 'chainConfigV2', isMut: true, isSigner: false, docs: ['handler.'] },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetMemberLaneInlineParams' } }],
    },
    {
      name: 'setMemberRemoteTokens',
      docs: ["Replaces members' remote tokens (batched; pool owner)."],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        {
          name: 'groupRegistry',
          isMut: true,
          isSigner: false,
          docs: ['join. Loaded and checked by the handlers.'],
        },
        {
          name: 'groupApprover',
          isMut: false,
          isSigner: true,
          isOptional: true,
          docs: [
            '`join_group` only: a `CONFIG` or `TOKEN_MANAGER` holder (EVM token registration), required',
            'unless the group has open membership.',
          ],
        },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetMemberRemoteTokensParams' } }],
    },
    {
      name: 'setParityCutover',
      docs: [
        "The group owner's one-way 2h cutover: revision-0 lanes and unbound rate-limit records fail",
        'closed from then on. Every chain record is a remaining account.',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [],
    },
    {
      name: 'setPolicyDefault',
      docs: [
        "Sets one class of a named policy's default and writes it into every chain record of the",
        'policy that follows the default (all of them as remaining accounts).',
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'policy', isMut: true, isSigner: false },
        {
          name: 'authority',
          isMut: false,
          isSigner: true,
          docs: [
            '`CONFIG`, `POLICY`, or the type roles of the fields the write changes (checked by the',
            'handler).',
          ],
        },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetPolicyDefaultParams' } }],
    },
    {
      name: 'setPolicyEngine',
      docs: [
        "Sets a security section's policy engine (attach on the new one, detach on the old one",
        'unless `skip_detach`).',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true, docs: ['Checked by the handler.'] },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetPolicyEngineParams' } }],
    },
    {
      name: 'setPolicyRateLimitBucket',
      docs: [
        'Sets one bucket config of a RATE_LIMIT default or record (G17). `CONFIG`, `POLICY` or',
        '`RATE_LIMIT`.',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true, docs: ['Checked by the handler.'] },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetPolicyRateLimitBucketParams' } }],
    },
    {
      name: 'setRateLimitAdmin',
      docs: [
        'Sets the rate-limit admin for a token pool.',
        'The rate-limit admin may call set_chain_rate_limit without being the pool owner.',
      ],
      accounts: [
        { name: 'state', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
      ],
      args: [
        { name: 'mint', type: 'publicKey' },
        { name: 'newRateLimitAdmin', type: 'publicKey' },
      ],
    },
    {
      name: 'setRateLimitDecimals',
      docs: [
        "Binds a RATE_LIMIT target's decimals with an on-chain proof (G2): `Begin`, the",
        'permissionless `Prove` steps, `Finish`, or `Cancel`.',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true, docs: ['Checked by the handler.'] },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetRateLimitDecimalsParams' } }],
    },
    {
      name: 'setRmn',
      docs: [
        "Updates the RMN Remote address on an individual token pool's State.",
        'Only callable by the upgrade authority if they also own the pool.',
      ],
      accounts: [
        { name: 'state', isMut: true, isSigner: false },
        { name: 'mint', isMut: false, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'program', isMut: false, isSigner: false },
        { name: 'programData', isMut: false, isSigner: false },
      ],
      args: [{ name: 'rmnAddress', type: 'publicKey' }],
    },
    {
      name: 'setRouter',
      docs: [
        "Updates the router address on an individual token pool's State.",
        'Changes the expected signer for lock/burn and release/mint calls.',
        'Only callable by the upgrade authority if they also own the pool.',
      ],
      accounts: [
        { name: 'state', isMut: true, isSigner: false },
        { name: 'mint', isMut: false, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'program', isMut: false, isSigner: false },
        { name: 'programData', isMut: false, isSigner: false },
      ],
      args: [{ name: 'newRouter', type: 'publicKey' }],
    },
    {
      name: 'setTokenPause',
      docs: [
        'Increment 2h (G9): a token-wide pause per direction of mints in a group, kept in a tail of',
        "each mint's `State` (remaining accounts: `State` and a relationship proof per mint).",
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        {
          name: 'authority',
          isMut: true,
          isSigner: true,
          docs: [
            'Setting needs the group owner or `PAUSER`, clearing the group owner or `UNPAUSER` (checked',
            'by the handler). Pays the rent of a new tail.',
          ],
        },
        {
          name: 'tokenOwner',
          isMut: false,
          isSigner: true,
          isOptional: true,
          docs: [
            "The mints' token owner (`State.config.owner`): its signature proves the relationship of a",
            'mint that is neither a member nor linked yet (a pause before join).',
          ],
        },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SetTokenPauseParams' } }],
    },
    {
      name: 'syncGroupCcvs',
      docs: ["Copies a chain record's CCVs into member lanes (permissionless, batched)."],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupChainPolicy', isMut: false, isSigner: false },
        {
          name: 'payer',
          isMut: true,
          isSigner: true,
          docs: [
            'Anyone: the copy is group-authorized data. Pays any growth of the lane accounts.',
          ],
        },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SyncGroupCcvsParams' } }],
    },
    {
      name: 'syncPolicyCcvs',
      docs: [
        "Copies a named policy's chain record CCVs into the lanes taking SECURITY from it",
        '(permissionless, batched).',
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        {
          name: 'policyChainRecord',
          isMut: false,
          isSigner: false,
          docs: [
            "The policy's record for `params.remote_chain_selector`, PDA-checked by the handler against",
            '`[POLICY_SEED, group, params.policy_id]` with its stored bump.',
          ],
        },
        {
          name: 'payer',
          isMut: true,
          isSigner: true,
          docs: [
            'Anyone: the copy is group-authorized data. Pays any growth of the lane accounts.',
          ],
        },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'SyncPolicyCcvsParams' } }],
    },
    {
      name: 'transferGroupOwnership',
      docs: [
        'Proposes a new group owner, who calls `accept_group_ownership` once the admin delay has',
        'passed; `Pubkey::default()` schedules a renounce (`renounce_group_ownership`).',
      ],
      accounts: [
        { name: 'group', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'TransferGroupOwnershipParams' } }],
    },
    {
      name: 'transferListAdmin',
      docs: ['Proposes a new admin for an allowlist or blocklist (current admin).'],
      accounts: [
        { name: 'list', isMut: true, isSigner: false },
        {
          name: 'authority',
          isMut: false,
          isSigner: true,
          docs: [
            'The admin (transfer) or the proposed admin (accept), checked by the handler. For an',
            "allowlist, also its group's owner, who may always propose a new admin (review 2e S1).",
          ],
        },
        {
          name: 'group',
          isMut: false,
          isSigner: false,
          isOptional: true,
          docs: ["The allowlist's group, when its owner transfers the admin role."],
        },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'TransferListAdminParams' } }],
    },
    {
      name: 'transferMintAuthorityToMultisig',
      docs: [
        'Transfers the mint authority from the pool-signer PDA to a multisig.',
        'Used when an operator wants shared, multi-party control over minting.',
        'Only the program upgrade authority may invoke this.',
      ],
      accounts: [
        { name: 'state', isMut: true, isSigner: false },
        { name: 'mint', isMut: true, isSigner: false },
        { name: 'tokenProgram', isMut: false, isSigner: false },
        { name: 'poolSigner', isMut: false, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'newMultisigMintAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
        { name: 'programData', isMut: false, isSigner: false },
      ],
      args: [],
    },
    {
      name: 'transferMintAuthorityToPdaSigner',
      docs: [
        'Transfers the mint authority back from a multisig to the pool-signer PDA.',
        'Used during migration cleanup to revert from a multisig back to direct',
        'pool-signer control.',
      ],
      accounts: [
        { name: 'state', isMut: false, isSigner: false },
        { name: 'mint', isMut: true, isSigner: false },
        { name: 'tokenProgram', isMut: false, isSigner: false },
        { name: 'poolSigner', isMut: false, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'currentMintAuthorityAccount', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
        { name: 'programData', isMut: false, isSigner: false },
      ],
      args: [],
    },
    {
      name: 'transferOwnership',
      docs: [
        'Initiates an ownership transfer for this token pool to a new proposed owner.',
        'The proposed owner must call accept_ownership to complete the handover.',
      ],
      accounts: [
        { name: 'state', isMut: true, isSigner: false },
        { name: 'mint', isMut: false, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
      ],
      args: [{ name: 'proposedOwner', type: 'publicKey' }],
    },
    {
      name: 'typeVersion',
      docs: [
        'Returns the program type (name) and version string encoded at build time.',
        'Offchain code calls this to confirm which program and version is deployed',
        'before sending any other instruction.',
      ],
      accounts: [],
      args: [],
      returns: 'string',
    },
    {
      name: 'unlinkLanes',
      docs: [
        'Unlinks lanes of one chain from a group, restoring their own configuration (batched).',
      ],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupChainPolicy', isMut: true, isSigner: false },
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'UnlinkLanesParams' } }],
    },
    {
      name: 'updateDefaultRmn',
      docs: [
        'Updates the default RMN Remote address stored in PoolConfig.',
        'New token pools created after this call will use the new RMN Remote.',
      ],
      accounts: [
        { name: 'config', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'program', isMut: false, isSigner: false },
        { name: 'programData', isMut: false, isSigner: false },
      ],
      args: [{ name: 'rmnAddress', type: 'publicKey' }],
    },
    {
      name: 'updateDefaultRouter',
      docs: [
        'Updates the default router address stored in PoolConfig.',
        'New token pools created after this call will use the new router.',
      ],
      accounts: [
        { name: 'config', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'program', isMut: false, isSigner: false },
        { name: 'programData', isMut: false, isSigner: false },
      ],
      args: [{ name: 'routerAddress', type: 'publicKey' }],
    },
    {
      name: 'updateSelfServedAllowed',
      docs: [
        'Enables or disables self-served pool initialization.',
        'When enabled, any mint authority may create a pool for their mint',
        'without requiring the program upgrade authority.',
      ],
      accounts: [
        { name: 'config', isMut: true, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'program', isMut: false, isSigner: false },
        { name: 'programData', isMut: false, isSigner: false },
      ],
      args: [{ name: 'selfServedAllowed', type: 'bool' }],
    },
    {
      name: 'withdrawFeeTokens',
      docs: [
        'Sweeps the fees this pool accrued for `mint` in a single fee token into a recipient token',
        "account of the pool owner's choosing. Restricted to the pool owner.",
        '',
        'If `amount` is provided, only the requested amount is transferred. Otherwise (if None) the',
        'entire balance is transferred.',
      ],
      accounts: [
        { name: 'state', isMut: false, isSigner: false },
        {
          name: 'mint',
          isMut: false,
          isSigner: false,
          docs: [
            'The token this pool wraps. Unrelated to `fee_token_mint`, but part of the fee vault seeds.',
          ],
        },
        { name: 'feeVault', isMut: false, isSigner: false },
        { name: 'feeVaultTokenAccount', isMut: true, isSigner: false },
        {
          name: 'recipient',
          isMut: true,
          isSigner: false,
          docs: [
            'Where the fees go. Freely chosen by the pool owner, unlike the executor and the CCVs, which',
            'pin the destination to a `fee_aggregator` held in their config.',
          ],
        },
        {
          name: 'feeTokenMint',
          isMut: false,
          isSigner: false,
          docs: [
            'The token the fees were billed in, which is whatever the sender paid with, so a pool',
            'accrues one vault ATA per fee token it has ever been paid in.',
          ],
        },
        { name: 'feeTokenProgram', isMut: false, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        {
          name: 'groupMember',
          isMut: false,
          isSigner: false,
          docs: [
            "member whose fees only the group's `FEE_COLLECTOR` withdraws (`withdraw_member_fee_tokens`),",
            'as on EVM. Not read otherwise.',
          ],
        },
      ],
      args: [{ name: 'amount', type: { option: 'u64' } }],
    },
    {
      name: 'withdrawMemberFeeTokens',
      docs: ["Withdraws a group member's fees in one fee token. `FEE_COLLECTOR` only."],
      accounts: [
        { name: 'group', isMut: false, isSigner: false },
        { name: 'groupMember', isMut: false, isSigner: false },
        { name: 'mint', isMut: false, isSigner: false },
        { name: 'feeVault', isMut: false, isSigner: false },
        { name: 'feeVaultTokenAccount', isMut: true, isSigner: false },
        {
          name: 'recipient',
          isMut: true,
          isSigner: false,
          docs: ['Any account of the fee token (EVM `withdrawFeeTokens` recipient).'],
        },
        { name: 'feeTokenMint', isMut: false, isSigner: false },
        { name: 'feeTokenProgram', isMut: false, isSigner: false },
        { name: 'authority', isMut: false, isSigner: true },
        { name: 'eventAuthority', isMut: false, isSigner: false },
        { name: 'program', isMut: false, isSigner: false },
      ],
      args: [{ name: 'amount', type: { option: 'u64' } }],
    },
  ],
  accounts: [
    {
      name: 'allowlist',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'bump', type: 'u8' },
          { name: 'group', type: 'publicKey' },
          { name: 'listId', type: 'publicKey' },
          { name: 'admin', type: 'publicKey' },
          { name: 'proposedAdmin', type: 'publicKey' },
          { name: 'enabled', type: 'bool' },
          { name: 'entryCount', type: 'u32' },
          { name: 'reserved', type: { array: ['u8', 32] } },
        ],
      },
    },
    {
      name: 'blocklist',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'bump', type: 'u8' },
          { name: 'creator', type: 'publicKey' },
          { name: 'blocklistId', type: 'publicKey' },
          { name: 'admin', type: 'publicKey' },
          { name: 'proposedAdmin', type: 'publicKey' },
          { name: 'entryCount', type: 'u32' },
          { name: 'reserved', type: { array: ['u8', 32] } },
        ],
      },
    },
    {
      name: 'chainConfig',
      type: { kind: 'struct', fields: [{ name: 'base', type: { defined: 'BaseChain' } }] },
    },
    {
      name: 'chainConfigOverride',
      type: {
        kind: 'struct',
        fields: [
          { name: 'bump', type: 'u8' },
          { name: 'version', type: 'u8' },
          { name: 'base', type: { defined: 'BaseOverrideConfig' } },
        ],
      },
    },
    {
      name: 'chainConfigV2',
      type: {
        kind: 'struct',
        fields: [
          { name: 'bump', type: 'u8' },
          { name: 'version', type: 'u8' },
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'mint', type: 'publicKey' },
          {
            name: 'allowedFinalityConfig',
            docs: [
              'Allowed finality policy for *outbound* (lock_or_burn) transfers on this lane.',
              "Mirrors EVM's pool-wide `s_allowedFinalityConfig`. Zero-initialized",
              '(`WAIT_FOR_FINALITY`) means only full-finality transfers are permitted.',
            ],
            type: { defined: 'FinalityConfig' },
          },
          { name: 'tokenTransferFeeConfig', type: { defined: 'TokenTransferFeeConfig' } },
          { name: 'ccvConfig', type: { defined: 'CCVConfig' } },
        ],
      },
    },
    {
      name: 'group',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'bump', type: 'u8' },
          {
            name: 'groupId',
            docs: ['Chosen by the creator; only used to derive the address.'],
            type: 'publicKey',
          },
          { name: 'owner', type: 'publicKey' },
          { name: 'proposedOwner', type: 'publicKey' },
          {
            name: 'legacyRoles',
            docs: [
              'The 2a-2f roles, read only by `migrate_group`, which clears them. Kept in place so every',
              'later field keeps its offset (the resolvers read `hook_lookup_table` from a version-1 group).',
            ],
            type: { defined: 'LegacyGroupRoles' },
          },
          {
            name: 'maxBpsFee',
            docs: [
              "Cap on every BPS fee of the group's records. Only the owner can change it, and only down.",
            ],
            type: 'u16',
          },
          {
            name: 'openMembership',
            docs: [
              'When set, joining needs only the lane owner; otherwise the group owner must co-sign.',
            ],
            type: 'bool',
          },
          {
            name: 'paused',
            docs: [
              'Mirrors `GroupChainPolicy.group_paused`, so records added while paused start paused.',
            ],
            type: 'bool',
          },
          {
            name: 'minCcvActivationDelay',
            docs: [
              'Minimum notice, in seconds, for a scheduled CCV change (at most',
              '`MAX_MIN_CCV_ACTIVATION_DELAY`). A decrease waits out the notice in force (see',
              '`pending_min_ccv_activation_delay`).',
            ],
            type: 'u64',
          },
          { name: 'defaultPolicy', type: { defined: 'PolicySections' } },
          {
            name: 'ccvEpochCounter',
            docs: [
              'Group-wide CCV epoch counter: every scheduled set of the group (default or chain record)',
              'takes the next value, so no two sets ever share an epoch (review 2c B1).',
            ],
            type: 'u64',
          },
          {
            name: 'pendingMinCcvActivationDelay',
            docs: [
              'A lowered `min_ccv_activation_delay`, applied from `pending_min_ccv_activation_delay_at`',
              '(0 = none).',
            ],
            type: 'u64',
          },
          { name: 'pendingMinCcvActivationDelayAt', type: 'i64' },
          {
            name: 'nextPolicyId',
            docs: [
              'Named policies are numbered `0..next_policy_id` (`create_policy` takes the next id), so the',
              'group can enumerate them (`observe_group`), closed ones leaving gaps.',
            ],
            type: 'u32',
          },
          {
            name: 'securityGeneration',
            docs: [
              'Bumped on every ownership acceptance (review 2d S3). Named SECURITY records carry the',
              'generation they were last reset or written in; a record from an older generation fails closed',
              'until the new owner resets it (`reset_policy_security`).',
            ],
            type: 'u32',
          },
          {
            name: 'hookLookupTable',
            docs: [
              "An address lookup table the owner keeps with the group's static hook accounts (named",
              'records, hook authority, engine program and statics). The resolvers return it with the hook',
              'accounts, so a lane with four named slots and every hook still fits a transaction (review 2e',
              'S4). Carved from `reserved`: `Pubkey::default()` = none.',
            ],
            type: 'publicKey',
          },
          {
            name: 'chainSelectors',
            docs: [
              'Chains the group has a `GroupChainPolicy` for (at most `MAX_GROUP_CHAINS`). Group-wide',
              'writes take all of them.',
            ],
            type: { vec: 'u64' },
          },
          {
            name: 'roles',
            docs: [
              'The EVM roles and their holders (increment 2g). Appended after the variable-size',
              '`chain_selectors`: a version-1 account is shorter than any table, so it never decodes as one.',
              'Boxed (same encoding): the 1,548-byte table kept the decoded `Group` within the SBF stack',
              'frame once `parity` was added (2h).',
            ],
            type: { defined: 'GroupRoleTable' },
          },
          {
            name: 'admin',
            docs: [
              "The owner's `DEFAULT_ADMIN_ROLE` rules (admin delay, transfer schedule) and the group fee",
              'recipient (2g B5, B6), after the role table.',
            ],
            type: { defined: 'GroupAdminRules' },
          },
          {
            name: 'parity',
            docs: [
              'The 2h parity state (version 3, §8.1): the G2 decimals binding and its proof session, and',
              'the one-way cutover. Appended after `admin`; `migrate_group` writes it zero-filled.',
            ],
            type: { defined: 'GroupParity2h' },
          },
        ],
      },
    },
    {
      name: 'groupChainPolicy',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'bump', type: 'u8' },
          { name: 'group', type: 'publicKey' },
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'inheritsDefault',
            docs: [
              'One bit per `PolicyClass` (`PolicyClass::bit`): the class follows the group default.',
            ],
            type: 'u16',
          },
          { name: 'groupPaused', type: 'bool' },
          { name: 'pausedOutbound', type: 'bool' },
          { name: 'pausedInbound', type: 'bool' },
          {
            name: 'memberLaneCount',
            docs: [
              'Lanes linked to the group on this chain. A record with members cannot be closed.',
            ],
            type: 'u32',
          },
          { name: 'policy', type: { defined: 'PolicySections' } },
          {
            name: 'poolDataDemand',
            docs: ["What the member lanes need from `policy`'s pool-data settings."],
            type: { defined: 'PoolDataDemand' },
          },
          {
            name: 'maxBpsFee',
            docs: [
              'Mirror of `Group.max_bps_fee`, written by `add_group_chain` and `set_group_settings`, so the',
              'transfer path enforces the cap on any policy-sourced fee without another account (review 2d',
              'S2). `max_bps_fee_set` = false only on records written before the mirror existed.',
            ],
            type: 'u16',
          },
          { name: 'maxBpsFeeSet', type: 'bool' },
          {
            name: 'securityGeneration',
            docs: ['Mirror of `Group.security_generation`, written on ownership acceptance.'],
            type: 'u32',
          },
          {
            name: 'laneMode',
            docs: [
              'Group-driven lanes on this chain (increment 2f, `set_group_chain_lanes`): none, every',
              "member, or the members in the subset bitmap stored after the record's fixed allocation",
              '(see [`GROUP_CHAIN_POLICY_FIXED_LEN`]). Carved from `reserved`: older records read `Off`.',
            ],
            type: { defined: 'GroupLaneMode' },
          },
          {
            name: 'drivenLanesPaused',
            docs: [
              'Group-driven lanes on this chain are paused in both directions (they can be materialized',
              'and inspected, not used). Enabling a chain from `Off` must set it (review 2f S2); clearing it',
              'needs the owner or `unpauser`. Hand-linked lanes ignore it.',
            ],
            type: 'bool',
          },
          {
            name: 'rateLimitDecimals',
            docs: [
              "Mirror of the group's rate-limit decimals binding (G2); meaningful when",
              '`rate_limit_decimals_set`.',
            ],
            type: 'u8',
          },
          { name: 'rateLimitDecimalsSet', type: 'bool' },
          {
            name: 'parityCutover',
            docs: [
              'Mirror of `Group.parity.parity_cutover` (§7.5), read on every linked transfer.',
            ],
            type: 'bool',
          },
          {
            name: 'bindingSession',
            docs: [
              'The binding session (`Group.parity.binding_session_counter`) the counters below belong to.',
            ],
            type: 'u32',
          },
          {
            name: 'bindingProved',
            docs: ['Lanes of this record counted in `binding_session`.'],
            type: 'u32',
          },
          {
            name: 'bindingStranded',
            docs: [
              'Lanes counted with other decimals under `force` (they fail their transfers once bound).',
            ],
            type: 'u32',
          },
          { name: 'reserved', type: { array: ['u8', 27] } },
        ],
      },
    },
    {
      name: 'policy',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'bump', type: 'u8' },
          { name: 'group', type: 'publicKey' },
          { name: 'policyId', type: 'u32' },
          {
            name: 'classes',
            docs: [
              'One bit per `PolicyClass` (`PolicyClass::bit`) the policy carries. Lanes may take only',
              'these classes from it, and only these sections are written.',
            ],
            type: 'u16',
          },
          { name: 'defaultPolicy', type: { defined: 'PolicySections' } },
          {
            name: 'securityGeneration',
            docs: [
              "The group's `security_generation` this policy's SECURITY default was last reset or written in.",
            ],
            type: 'u32',
          },
          {
            name: 'rateLimitDecimals',
            docs: [
              'Version 2: the rate-limit decimals binding of a policy carrying RATE_LIMIT (G2).',
            ],
            type: 'u8',
          },
          { name: 'rateLimitDecimalsSet', type: 'bool' },
          { name: 'reserved', type: { array: ['u8', 58] } },
          {
            name: 'chainSelectors',
            docs: [
              'Chains the policy has a `PolicyChainRecord` for. A policy with records cannot be closed',
              '(`PolicyHasRecords`); policy-wide writes take all of them.',
            ],
            type: { vec: 'u64' },
          },
        ],
      },
    },
    {
      name: 'policyChainRecord',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'bump', type: 'u8' },
          { name: 'policy', type: 'publicKey' },
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'group', type: 'publicKey' },
          {
            name: 'classes',
            docs: ["Copied from the policy at creation (fixed for the policy's life)."],
            type: 'u16',
          },
          { name: 'inheritsDefault', type: 'u16' },
          {
            name: 'laneRefCount',
            docs: [
              'Lanes referencing this record for any class. A record in use cannot be closed',
              '(`PolicyInUse`).',
            ],
            type: 'u32',
          },
          { name: 'sections', type: { defined: 'PolicySections' } },
          {
            name: 'poolDataDemand',
            docs: ["What the referencing lanes need from `sections`' pool-data settings."],
            type: { defined: 'PoolDataDemand' },
          },
          {
            name: 'securityGeneration',
            docs: [
              "The group's `security_generation` this record's SECURITY section was last reset or written",
              'in; an older one fails transfers closed (review 2d S3).',
            ],
            type: 'u32',
          },
          {
            name: 'rateLimitDecimals',
            docs: ["Mirror of the policy's rate-limit decimals binding (G2)."],
            type: 'u8',
          },
          { name: 'rateLimitDecimalsSet', type: 'bool' },
          {
            name: 'bindingSession',
            docs: ['See `GroupChainPolicy::binding_session` and the counters after it.'],
            type: 'u32',
          },
          { name: 'bindingProved', type: 'u32' },
          { name: 'bindingStranded', type: 'u32' },
          { name: 'reserved', type: { array: ['u8', 45] } },
        ],
      },
    },
    {
      name: 'poolConfig',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'selfServedAllowed', type: 'bool' },
          { name: 'router', type: 'publicKey' },
          { name: 'rmnRemote', type: 'publicKey' },
        ],
      },
    },
    {
      name: 'state',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'config', type: { defined: 'BaseConfig' } },
        ],
      },
    },
  ],
  types: [
    {
      name: 'ActivateGroupCcvsNowParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: { option: 'u64' } },
          { name: 'policyId', type: { option: 'u32' } },
          { name: 'outbound', type: { vec: 'publicKey' } },
          { name: 'inbound', type: { vec: 'publicKey' } },
        ],
      },
    },
    {
      name: 'AddGroupChainParams',
      type: { kind: 'struct', fields: [{ name: 'remoteChainSelector', type: 'u64' }] },
    },
    {
      name: 'Allowlist',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'bump', type: 'u8' },
          { name: 'group', type: 'publicKey' },
          { name: 'listId', type: 'publicKey' },
          { name: 'admin', type: 'publicKey' },
          { name: 'proposedAdmin', type: 'publicKey' },
          { name: 'enabled', type: 'bool' },
          { name: 'entryCount', type: 'u32' },
          { name: 'reserved', type: { array: ['u8', 32] } },
        ],
      },
    },
    {
      name: 'ApplyListUpdatesParams',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'adds',
            docs: [
              'Entries to add: senders (32-byte keys) for an allowlist; addresses of any chain (normalized',
              'before hashing) for a blocklist. Their entry PDAs follow as remaining accounts (writable),',
              'then those of `removes`, in order.',
            ],
            type: { vec: 'bytes' },
          },
          { name: 'removes', type: { vec: 'bytes' } },
        ],
      },
    },
    {
      name: 'AssignLanePoliciesParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'typeSource',
            docs: [
              'Per `PolicyType` (by `PolicyType::index`): 0 = inline, 1 = the group default, 2..=5 = the',
              'named policy in `policy_slots[source - 2]`. Applied to every lane of the batch. Each lane',
              'keeps its trust source (`set_member_lane_inline(RemotePools)`); it is cleared when',
              'RemotePool leaves inline.',
            ],
            type: { array: ['u8', 6] },
          },
          {
            name: 'policySlots',
            docs: [
              'The named policies (`Policy` accounts) the slots hold; unused slots are the default key. A',
              "slot a lane's trust source names counts as used.",
            ],
            type: { array: ['publicKey', 4] },
          },
          {
            name: 'recordCount',
            docs: [
              'How many leading remaining accounts are `PolicyChainRecord`s (writable): every record',
              'referenced before or after by any lane of the batch, for this chain.',
            ],
            type: 'u8',
          },
          {
            name: 'trustedPoolsSource',
            docs: [
              "`Some`: also sets each lane's trust source (`ChainConfigV2Ext.trusted_pools_source`: 0",
              'none, 1 the group record, `2..=5` a named slot), as `set_member_lane_inline(RemotePools)`',
              "would, in the same call; RemotePool must then be inline (the slot is RemotePool's, §5.4).",
              'A named trust record must carry RemotePool and is counted in its `lane_ref_count` (M4).',
              '`None`: each lane keeps its trust source.',
            ],
            type: { option: 'u8' },
          },
        ],
      },
    },
    {
      name: 'BaseChain',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remote', type: { defined: 'RemoteConfig' } },
          { name: 'inboundRateLimit', type: { defined: 'RateLimitTokenBucket' } },
          { name: 'outboundRateLimit', type: { defined: 'RateLimitTokenBucket' } },
        ],
      },
    },
    {
      name: 'BaseConfig',
      type: {
        kind: 'struct',
        fields: [
          { name: 'tokenProgram', type: 'publicKey' },
          { name: 'mint', type: 'publicKey' },
          { name: 'decimals', type: 'u8' },
          { name: 'poolSigner', type: 'publicKey' },
          { name: 'poolTokenAccount', type: 'publicKey' },
          { name: 'owner', type: 'publicKey' },
          { name: 'proposedOwner', type: 'publicKey' },
          { name: 'rateLimitAdmin', type: 'publicKey' },
          { name: 'routerOnrampAuthority', type: 'publicKey' },
          { name: 'router', type: 'publicKey' },
          {
            name: 'rebalancer',
            docs: [
              'Set the rebalancer address for the pool; if set to the default "no rebalance" address',
              '(Pubkey::default()), no rebalance is allowed.',
            ],
            type: 'publicKey',
          },
          {
            name: 'canAcceptLiquidity',
            docs: [
              'DEPRECATED: this field is no longer enforced at runtime. It is kept for backward',
              'compatibility (no PDA migration) and is always initialized to `true`.',
              'To disable inflows operationally, set the rebalancer to `Pubkey::default()`.',
            ],
            type: 'bool',
          },
          { name: 'listEnabled', type: 'bool' },
          { name: 'allowList', type: { vec: 'publicKey' } },
          { name: 'rmnRemote', type: 'publicKey' },
        ],
      },
    },
    {
      name: 'BaseOverrideConfig',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'mint', type: 'publicKey' },
          { name: 'inboundRateLimit', type: { defined: 'RateLimitTokenBucket' } },
          { name: 'outboundRateLimit', type: { defined: 'RateLimitTokenBucket' } },
          { name: 'overrideType', type: { defined: 'PoolChainConfigOverrideType' } },
        ],
      },
    },
    {
      name: 'BindingStep',
      docs: ['One step of a binding session (§1.3).'],
      type: {
        kind: 'enum',
        variants: [
          {
            name: 'Begin',
            fields: [
              { name: 'decimals', type: 'u8' },
              { name: 'force', type: 'bool' },
            ],
          },
          { name: 'Prove', fields: [{ name: 'remoteChainSelector', type: 'u64' }] },
          { name: 'Finish', fields: [{ name: 'acceptProved', type: 'bool' }] },
          { name: 'Cancel' },
        ],
      },
    },
    {
      name: 'Blocklist',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'bump', type: 'u8' },
          { name: 'creator', type: 'publicKey' },
          { name: 'blocklistId', type: 'publicKey' },
          { name: 'admin', type: 'publicKey' },
          { name: 'proposedAdmin', type: 'publicKey' },
          { name: 'entryCount', type: 'u32' },
          { name: 'reserved', type: { array: ['u8', 32] } },
        ],
      },
    },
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
      name: 'ChainConfig',
      type: { kind: 'struct', fields: [{ name: 'base', type: { defined: 'BaseChain' } }] },
    },
    {
      name: 'ChainConfigOverride',
      type: {
        kind: 'struct',
        fields: [
          { name: 'bump', type: 'u8' },
          { name: 'version', type: 'u8' },
          { name: 'base', type: { defined: 'BaseOverrideConfig' } },
        ],
      },
    },
    {
      name: 'ChainConfigV2',
      type: {
        kind: 'struct',
        fields: [
          { name: 'bump', type: 'u8' },
          { name: 'version', type: 'u8' },
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'mint', type: 'publicKey' },
          {
            name: 'allowedFinalityConfig',
            docs: [
              'Allowed finality policy for *outbound* (lock_or_burn) transfers on this lane.',
              "Mirrors EVM's pool-wide `s_allowedFinalityConfig`. Zero-initialized",
              '(`WAIT_FOR_FINALITY`) means only full-finality transfers are permitted.',
            ],
            type: { defined: 'FinalityConfig' },
          },
          { name: 'tokenTransferFeeConfig', type: { defined: 'TokenTransferFeeConfig' } },
          { name: 'ccvConfig', type: { defined: 'CCVConfig' } },
        ],
      },
    },
    {
      name: 'ClearRecordLegacyPoolsParams',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'remoteChainSelector',
            docs: [
              '`Some(chain)`: exactly one record, of `chain`. `None`: every record passed (to clear every',
              'record of the group or of a policy, pass all of them).',
            ],
            type: { option: 'u64' },
          },
          {
            name: 'policyId',
            docs: [
              "`None`: the records are the group's chain records. `Some(id)`: they are the named policy",
              "`id`'s chain records.",
            ],
            type: { option: 'u32' },
          },
        ],
      },
    },
    {
      name: 'CloseGroupLanesParams',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'recordCount',
            docs: [
              'The leading remaining accounts are the named policy chain records (writable) the lanes',
              "reference: their references are released (review 2f S1). The group owner's wallet follows",
              'them, then the lanes.',
            ],
            type: 'u8',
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
      name: 'CreateAllowlistParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'listId', type: 'publicKey' },
          {
            name: 'enabled',
            docs: ["Fixed for the list's life (EVM constructor-time `allowlistEnabled`)."],
            type: 'bool',
          },
          { name: 'admin', type: 'publicKey' },
        ],
      },
    },
    {
      name: 'CreateBlocklistParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'blocklistId', type: 'publicKey' },
          { name: 'admin', type: 'publicKey' },
        ],
      },
    },
    {
      name: 'CreateGroupParams',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'groupId',
            docs: ["Any key the creator picks; the group's address is `[GROUP_SEED, group_id]`."],
            type: 'publicKey',
          },
          {
            name: 'maxBpsFee',
            docs: [
              "Cap on every BPS fee the group's records may charge (at most 10,000). `None` sets",
              '`DEFAULT_GROUP_MAX_BPS_FEE` (1,000). After creation the cap can only go down.',
            ],
            type: { option: 'u16' },
          },
          {
            name: 'openMembership',
            docs: ["When set, lane owners join without the group owner's signature."],
            type: 'bool',
          },
          {
            name: 'minCcvActivationDelay',
            docs: ['Minimum notice, in seconds, for a scheduled CCV change.'],
            type: 'u64',
          },
          {
            name: 'rateLimitDecimals',
            docs: [
              "The decimals the group's rate limits are expressed in (G2, required): every lane taking",
              'RATE_LIMIT from the group must be of a mint with these decimals.',
            ],
            type: 'u8',
          },
        ],
      },
    },
    {
      name: 'CreatePolicyParams',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'policyId',
            docs: [
              "Must be the group's `next_policy_id`: policies are numbered from 0 so the group can enumerate",
              "them. The policy's address is `[POLICY_SEED, group, policy_id_le]`.",
            ],
            type: 'u32',
          },
          {
            name: 'classes',
            docs: [
              'One bit per type (`PolicyType::bit`) the policy carries; at least one. Creating it needs the',
              'role of every type it carries (or `CONFIG`, `POLICY`).',
            ],
            type: 'u16',
          },
          {
            name: 'rateLimitDecimals',
            docs: [
              'The decimals of its rate limits (G2): required when `classes` carries RATE_LIMIT, refused',
              'otherwise (`RateLimitDecimalsRequired`).',
            ],
            type: { option: 'u8' },
          },
        ],
      },
    },
    {
      name: 'DeleteChainConfigOverrideParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'mint', type: 'publicKey' },
          { name: 'overrideType', type: { defined: 'PoolChainConfigOverrideType' } },
        ],
      },
    },
    {
      name: 'DeriveAccountsResponse',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'askAgainWith',
            type: { vec: { defined: 'base_token_pool::v1::CcipAccountMeta' } },
          },
          {
            name: 'accountsToSave',
            type: { vec: { defined: 'base_token_pool::v1::CcipAccountMeta' } },
          },
          { name: 'lookUpTablesToSave', type: { vec: 'publicKey' } },
          { name: 'currentStage', type: 'string' },
          { name: 'nextStage', type: 'string' },
        ],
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
      name: 'DetachMemberLanesParams',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'recordCount',
            docs: [
              'The leading remaining accounts are the named policy chain records (writable) the lanes',
              "reference; the group owner's wallet (the fallback receiver) follows them, then the lanes.",
            ],
            type: 'u8',
          },
        ],
      },
    },
    {
      name: 'EditPolicyChainRecordParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'policyId', type: 'u32' },
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'section',
            docs: [
              'Written to the chain record, which stops following the policy default for that class.',
            ],
            type: { defined: 'PolicySection' },
          },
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
      name: 'GetFeeParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'amount', type: 'u64' },
          { name: 'localToken', type: 'publicKey' },
          { name: 'feeToken', type: 'publicKey' },
          { name: 'requestedFinalityConfig', type: { defined: 'FinalityConfig' } },
          { name: 'tokenArgs', type: 'bytes' },
        ],
      },
    },
    {
      name: 'GetFeeResult',
      type: {
        kind: 'struct',
        fields: [
          { name: 'destGasLimit', type: 'u32' },
          { name: 'destBytesOverhead', type: 'u32' },
          { name: 'fee', type: 'u32' },
          { name: 'tokenFeeBps', type: 'u16' },
          { name: 'isEnabled', type: 'bool' },
        ],
      },
    },
    {
      name: 'GetRequiredCCVsIn',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'amount',
            docs: [
              'Token amount used to determine the required CCVs.',
              '',
              "For inbound transfers, the amount is denominated in the remote token's decimals",
              'and must be converted to local token decimals before applying amount-based CCV',
              'policies. For outbound transfers, the amount is already denominated in local',
              "token decimals, but is the gross amount before the pool's in-token BPS fee: the",
              'pool deducts that fee before applying amount-based CCV policies, as it only sends',
              'the post-fee remainder cross-chain. Inbound amounts are already post-fee.',
            ],
            type: { defined: 'ProtocolAmount' },
          },
          { name: 'localToken', type: 'publicKey' },
          { name: 'direction', type: { defined: 'MessageDirection' } },
          { name: 'requestedFinalityConfig', type: { defined: 'FinalityConfig' } },
        ],
      },
    },
    {
      name: 'GetRequiredCCVsOut',
      type: { kind: 'struct', fields: [{ name: 'requiredCcvs', type: { vec: 'publicKey' } }] },
    },
    {
      name: 'Group',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'bump', type: 'u8' },
          {
            name: 'groupId',
            docs: ['Chosen by the creator; only used to derive the address.'],
            type: 'publicKey',
          },
          { name: 'owner', type: 'publicKey' },
          { name: 'proposedOwner', type: 'publicKey' },
          {
            name: 'legacyRoles',
            docs: [
              'The 2a-2f roles, read only by `migrate_group`, which clears them. Kept in place so every',
              'later field keeps its offset (the resolvers read `hook_lookup_table` from a version-1 group).',
            ],
            type: { defined: 'LegacyGroupRoles' },
          },
          {
            name: 'maxBpsFee',
            docs: [
              "Cap on every BPS fee of the group's records. Only the owner can change it, and only down.",
            ],
            type: 'u16',
          },
          {
            name: 'openMembership',
            docs: [
              'When set, joining needs only the lane owner; otherwise the group owner must co-sign.',
            ],
            type: 'bool',
          },
          {
            name: 'paused',
            docs: [
              'Mirrors `GroupChainPolicy.group_paused`, so records added while paused start paused.',
            ],
            type: 'bool',
          },
          {
            name: 'minCcvActivationDelay',
            docs: [
              'Minimum notice, in seconds, for a scheduled CCV change (at most',
              '`MAX_MIN_CCV_ACTIVATION_DELAY`). A decrease waits out the notice in force (see',
              '`pending_min_ccv_activation_delay`).',
            ],
            type: 'u64',
          },
          { name: 'defaultPolicy', type: { defined: 'PolicySections' } },
          {
            name: 'ccvEpochCounter',
            docs: [
              'Group-wide CCV epoch counter: every scheduled set of the group (default or chain record)',
              'takes the next value, so no two sets ever share an epoch (review 2c B1).',
            ],
            type: 'u64',
          },
          {
            name: 'pendingMinCcvActivationDelay',
            docs: [
              'A lowered `min_ccv_activation_delay`, applied from `pending_min_ccv_activation_delay_at`',
              '(0 = none).',
            ],
            type: 'u64',
          },
          { name: 'pendingMinCcvActivationDelayAt', type: 'i64' },
          {
            name: 'nextPolicyId',
            docs: [
              'Named policies are numbered `0..next_policy_id` (`create_policy` takes the next id), so the',
              'group can enumerate them (`observe_group`), closed ones leaving gaps.',
            ],
            type: 'u32',
          },
          {
            name: 'securityGeneration',
            docs: [
              'Bumped on every ownership acceptance (review 2d S3). Named SECURITY records carry the',
              'generation they were last reset or written in; a record from an older generation fails closed',
              'until the new owner resets it (`reset_policy_security`).',
            ],
            type: 'u32',
          },
          {
            name: 'hookLookupTable',
            docs: [
              "An address lookup table the owner keeps with the group's static hook accounts (named",
              'records, hook authority, engine program and statics). The resolvers return it with the hook',
              'accounts, so a lane with four named slots and every hook still fits a transaction (review 2e',
              'S4). Carved from `reserved`: `Pubkey::default()` = none.',
            ],
            type: 'publicKey',
          },
          {
            name: 'chainSelectors',
            docs: [
              'Chains the group has a `GroupChainPolicy` for (at most `MAX_GROUP_CHAINS`). Group-wide',
              'writes take all of them.',
            ],
            type: { vec: 'u64' },
          },
          {
            name: 'roles',
            docs: [
              'The EVM roles and their holders (increment 2g). Appended after the variable-size',
              '`chain_selectors`: a version-1 account is shorter than any table, so it never decodes as one.',
              'Boxed (same encoding): the 1,548-byte table kept the decoded `Group` within the SBF stack',
              'frame once `parity` was added (2h).',
            ],
            type: { defined: 'GroupRoleTable' },
          },
          {
            name: 'admin',
            docs: [
              "The owner's `DEFAULT_ADMIN_ROLE` rules (admin delay, transfer schedule) and the group fee",
              'recipient (2g B5, B6), after the role table.',
            ],
            type: { defined: 'GroupAdminRules' },
          },
          {
            name: 'parity',
            docs: [
              'The 2h parity state (version 3, §8.1): the G2 decimals binding and its proof session, and',
              'the one-way cutover. Appended after `admin`; `migrate_group` writes it zero-filled.',
            ],
            type: { defined: 'GroupParity2h' },
          },
        ],
      },
    },
    {
      name: 'GroupAdminRules',
      docs: [
        "The group owner's `DEFAULT_ADMIN_ROLE` rules (OpenZeppelin `AccessControlDefaultAdminRules`,",
        "EVM `PoolConfigManager` parity, 2g B6) and the group's fee recipient (2g B5). Stored after the",
        'role table. Schedules are unix seconds; 0 = none. A schedule has passed once `at < now`,',
        "exactly OpenZeppelin's `_hasSchedulePassed` (`schedule < block.timestamp`): at `now == at` it has",
        'not, so even a zero delay is accepted only from the next second.',
      ],
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'delay',
            docs: [
              'The admin delay (`defaultAdminDelay`) until `pending_delay_at`; 0 for a new or migrated',
              'group, as the EVM `PoolConfigManager`.',
            ],
            type: 'u64',
          },
          {
            name: 'pendingDelay',
            docs: ['The delay that applies from `pending_delay_at` (`pendingDefaultAdminDelay`).'],
            type: 'u64',
          },
          { name: 'pendingDelayAt', type: 'i64' },
          {
            name: 'transferAt',
            docs: [
              'When the pending ownership transfer (`Group.proposed_owner`) can be accepted, or, with no',
              'proposed owner, when the owner can renounce (`pendingDefaultAdmin` schedule); 0 = none.',
            ],
            type: 'i64',
          },
          {
            name: 'feeRecipient',
            docs: [
              "Receives a leaving member's fee vault balance (`close_group_members`); set only by",
              '`FEE_COLLECTOR` (EVM: only it collects fees). Required before any join and before a',
              'renounce; never cleared once set.',
            ],
            type: 'publicKey',
          },
        ],
      },
    },
    {
      name: 'GroupChainPolicy',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'bump', type: 'u8' },
          { name: 'group', type: 'publicKey' },
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'inheritsDefault',
            docs: [
              'One bit per `PolicyClass` (`PolicyClass::bit`): the class follows the group default.',
            ],
            type: 'u16',
          },
          { name: 'groupPaused', type: 'bool' },
          { name: 'pausedOutbound', type: 'bool' },
          { name: 'pausedInbound', type: 'bool' },
          {
            name: 'memberLaneCount',
            docs: [
              'Lanes linked to the group on this chain. A record with members cannot be closed.',
            ],
            type: 'u32',
          },
          { name: 'policy', type: { defined: 'PolicySections' } },
          {
            name: 'poolDataDemand',
            docs: ["What the member lanes need from `policy`'s pool-data settings."],
            type: { defined: 'PoolDataDemand' },
          },
          {
            name: 'maxBpsFee',
            docs: [
              'Mirror of `Group.max_bps_fee`, written by `add_group_chain` and `set_group_settings`, so the',
              'transfer path enforces the cap on any policy-sourced fee without another account (review 2d',
              'S2). `max_bps_fee_set` = false only on records written before the mirror existed.',
            ],
            type: 'u16',
          },
          { name: 'maxBpsFeeSet', type: 'bool' },
          {
            name: 'securityGeneration',
            docs: ['Mirror of `Group.security_generation`, written on ownership acceptance.'],
            type: 'u32',
          },
          {
            name: 'laneMode',
            docs: [
              'Group-driven lanes on this chain (increment 2f, `set_group_chain_lanes`): none, every',
              "member, or the members in the subset bitmap stored after the record's fixed allocation",
              '(see [`GROUP_CHAIN_POLICY_FIXED_LEN`]). Carved from `reserved`: older records read `Off`.',
            ],
            type: { defined: 'GroupLaneMode' },
          },
          {
            name: 'drivenLanesPaused',
            docs: [
              'Group-driven lanes on this chain are paused in both directions (they can be materialized',
              'and inspected, not used). Enabling a chain from `Off` must set it (review 2f S2); clearing it',
              'needs the owner or `unpauser`. Hand-linked lanes ignore it.',
            ],
            type: 'bool',
          },
          {
            name: 'rateLimitDecimals',
            docs: [
              "Mirror of the group's rate-limit decimals binding (G2); meaningful when",
              '`rate_limit_decimals_set`.',
            ],
            type: 'u8',
          },
          { name: 'rateLimitDecimalsSet', type: 'bool' },
          {
            name: 'parityCutover',
            docs: [
              'Mirror of `Group.parity.parity_cutover` (§7.5), read on every linked transfer.',
            ],
            type: 'bool',
          },
          {
            name: 'bindingSession',
            docs: [
              'The binding session (`Group.parity.binding_session_counter`) the counters below belong to.',
            ],
            type: 'u32',
          },
          {
            name: 'bindingProved',
            docs: ['Lanes of this record counted in `binding_session`.'],
            type: 'u32',
          },
          {
            name: 'bindingStranded',
            docs: [
              'Lanes counted with other decimals under `force` (they fail their transfers once bound).',
            ],
            type: 'u32',
          },
          { name: 'reserved', type: { array: ['u8', 27] } },
        ],
      },
    },
    {
      name: 'GroupChainPolicyObservation',
      type: {
        kind: 'struct',
        fields: [
          { name: 'observationVersion', type: 'u16' },
          { name: 'typeVersion', type: 'string' },
          { name: 'version', type: 'u8' },
          { name: 'group', type: 'publicKey' },
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'inheritsDefault', type: 'u16' },
          { name: 'groupPaused', type: 'bool' },
          { name: 'pausedOutbound', type: 'bool' },
          { name: 'pausedInbound', type: 'bool' },
          { name: 'memberLaneCount', type: 'u32' },
          { name: 'policy', type: { defined: 'PolicySections' } },
          {
            name: 'rateLimitDecimals',
            docs: ["The record's rate-limit decimals binding (G2); `None` = unbound."],
            type: { option: 'u8' },
          },
          { name: 'parityCutover', type: 'bool' },
          {
            name: 'bindingSession',
            docs: [
              'The binding session the two counters below belong to, and the lanes counted in it.',
            ],
            type: 'u32',
          },
          { name: 'bindingProved', type: 'u32' },
          { name: 'bindingStranded', type: 'u32' },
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
      name: 'GroupObservation',
      docs: [
        "A group's root, without its default policy (read it from any chain record that inherits, or",
        'from the account): return data is capped at 1,024 bytes.',
      ],
      type: {
        kind: 'struct',
        fields: [
          { name: 'observationVersion', type: 'u16' },
          { name: 'typeVersion', type: 'string' },
          { name: 'version', type: 'u8' },
          { name: 'groupId', type: 'publicKey' },
          { name: 'owner', type: 'publicKey' },
          { name: 'proposedOwner', type: 'publicKey' },
          {
            name: 'roleHolderCounts',
            docs: [
              'Holders per role, by `GroupRole` index (increment 2g); `observe_group_role` lists them.',
              'The full table does not fit the 1,024-byte return data.',
            ],
            type: { array: ['u8', 12] },
          },
          { name: 'maxBpsFee', type: 'u16' },
          { name: 'openMembership', type: 'bool' },
          { name: 'paused', type: 'bool' },
          { name: 'chainSelectors', type: { vec: 'u64' } },
          {
            name: 'nextPolicyId',
            docs: [
              'Named policies are numbered `0..next_policy_id` (closed ones leave gaps): the list an owner',
              'reviews after an ownership change.',
            ],
            type: 'u32',
          },
          { name: 'securityGeneration', type: 'u32' },
          { name: 'minCcvActivationDelay', type: 'u64' },
          {
            name: 'hookLookupTable',
            docs: [
              '`Pubkey::default()`: none. Its authority (if not frozen) can close it: review it after a',
              "hand-over (appended; `observation_version` is ccip_common's shared constant).",
            ],
            type: 'publicKey',
          },
          {
            name: 'parity',
            docs: [
              '2h (appended): the G2 rate-limit decimals binding, the open binding session, if any, and',
              'the one-way parity cutover.',
            ],
            type: { defined: 'GroupParity2h' },
          },
        ],
      },
    },
    {
      name: 'GroupParity2h',
      docs: [
        'The 2h parity state of a group (`Group.parity`, group version 3, §8.1): the G2 rate-limit',
        'decimals binding and its proof session, and the one-way cutover. Zero-filled by',
        '`migrate_group`: unbound, no cutover, no session.',
      ],
      type: {
        kind: 'struct',
        fields: [
          { name: 'rateLimitDecimals', type: 'u8' },
          { name: 'rateLimitDecimalsSet', type: 'bool' },
          { name: 'parityCutover', type: 'bool' },
          { name: 'bindingSessionCounter', type: 'u32' },
          { name: 'bindingActive', type: 'bool' },
          { name: 'bindingTargetPolicy', type: 'u32' },
          { name: 'bindingTargetIsPolicy', type: 'bool' },
          { name: 'bindingDecimals', type: 'u8' },
          { name: 'bindingForce', type: 'bool' },
          { name: 'reserved', type: { array: ['u8', 49] } },
        ],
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
      name: 'GroupRoleParams',
      docs: ['`grant_role` and `revoke_role` (OpenZeppelin `grantRole(role, account)`).'],
      type: {
        kind: 'struct',
        fields: [
          { name: 'role', type: { defined: 'GroupRole' } },
          { name: 'account', type: 'publicKey' },
        ],
      },
    },
    {
      name: 'GroupRoleSet',
      docs: ['The holders of one role: the first `count` entries of `holders`.'],
      type: {
        kind: 'struct',
        fields: [
          { name: 'count', type: 'u8' },
          { name: 'holders', type: { array: ['publicKey', 4] } },
        ],
      },
    },
    {
      name: 'GroupRoleTable',
      docs: [
        "Every role's holders, indexed by [`GroupRole::index`] (increment 2g, EVM `AccessControl`",
        'parity). Bounded at `MAX_ROLE_HOLDERS` per role: a fixed 1,548 bytes, so the group never moves',
        'on a grant, and a check is at most four 32-byte compares.',
      ],
      type: {
        kind: 'struct',
        fields: [{ name: 'sets', type: { array: [{ defined: 'GroupRoleSet' }, 12] } }],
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
      name: 'HookObservation',
      docs: [
        "A security section's hooks and who controls them (review 2e S1, N5, N10): what a new owner",
        'reviews after a hand-over. The admins are filled when the lists are passed as remaining',
        'accounts. A lane escapes these hooks when its SECURITY is inline, or comes from another record',
        '(a detached chain record, or a named policy without hooks).',
      ],
      type: {
        kind: 'struct',
        fields: [
          { name: 'observationVersion', type: 'u16' },
          {
            name: 'record',
            docs: ['The record observed: a `Group` or `Policy` (its default) or one chain record.'],
            type: 'publicKey',
          },
          { name: 'hook', type: { option: { defined: 'HookConfig' } } },
          { name: 'allowlistAdmin', type: { option: 'publicKey' } },
          { name: 'blocklistAdmin', type: { option: 'publicKey' } },
          {
            name: 'hookAuthority',
            docs: ["The pool's signer on engine calls for this record's group."],
            type: 'publicKey',
          },
        ],
      },
    },
    {
      name: 'InheritGroupDefaultParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'policyType',
            docs: [
              'The chain record copies the default for this type and follows it from now on. Connection',
              'and RemotePool have no default (`NoDefaultForPolicyType`).',
            ],
            type: { defined: 'PolicyType' },
          },
        ],
      },
    },
    {
      name: 'InitChainConfigOverrideParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'mint', type: 'publicKey' },
          { name: 'overrideType', type: { defined: 'PoolChainConfigOverrideType' } },
          { name: 'inbound', type: { defined: 'RateLimitConfig' } },
          { name: 'outbound', type: { defined: 'RateLimitConfig' } },
        ],
      },
    },
    {
      name: 'InitGroupLaneEntry',
      type: {
        kind: 'struct',
        fields: [
          { name: 'mint', type: 'publicKey' },
          {
            name: 'remote',
            docs: [
              "The lane's inline connection: remote token, decimals and the remote pools it trusts itself.",
            ],
            type: { defined: 'RemoteConfig' },
          },
        ],
      },
    },
    {
      name: 'InitGroupLanesParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'typeSource',
            docs: ['As `LinkLanesParams::type_source`.'],
            type: { array: ['u8', 6] },
          },
          {
            name: 'allowLegacyFromOwnPools',
            docs: ['As `LinkLanesParams::allow_legacy_from_own_pools`.'],
            type: 'bool',
          },
          {
            name: 'poolDataFormat',
            docs: [
              'The pool data the new lanes send while their RemotePool is inline (G8, EVM',
              '`useLegacyPoolDataOnSend`): no implicit value, `Long` toward EVM MultiTokenPools, `Legacy32`',
              'only toward standard pools.',
            ],
            type: { defined: 'PoolDataFormat' },
          },
          { name: 'lanes', type: { vec: { defined: 'InitGroupLaneEntry' } } },
        ],
      },
    },
    {
      name: 'InlineRemotePool',
      docs: [
        'One own pool of a linked lane (`set_member_lane_inline(RemotePools)`, EVM inline remote pool',
        'record): its address and whether it may send legacy pool data (EVM',
        "`allowLegacyPoolDataOnReceive`, default `false`, independent of the lane's send format).",
      ],
      type: {
        kind: 'struct',
        fields: [
          { name: 'address', type: { defined: 'RemoteAddress' } },
          { name: 'allowLegacyPoolDataOnReceive', type: 'bool' },
        ],
      },
    },
    {
      name: 'JoinGroupEntry',
      type: {
        kind: 'struct',
        fields: [
          { name: 'mint', type: 'publicKey' },
          {
            name: 'remoteTokens',
            docs: ["The remote tokens the member's group-driven lanes are created with, by chain."],
            type: { vec: { defined: 'MemberRemoteToken' } },
          },
        ],
      },
    },
    {
      name: 'JoinGroupParams',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'rentReceiver',
            docs: ["Receives the members' rent when they close (the first remaining account)."],
            type: 'publicKey',
          },
          { name: 'members', type: { vec: { defined: 'JoinGroupEntry' } } },
        ],
      },
    },
    {
      name: 'LaneGroupObservation',
      docs: ['What a lane actually applies, per class, after resolving its group link.'],
      type: {
        kind: 'struct',
        fields: [
          { name: 'observationVersion', type: 'u16' },
          { name: 'typeVersion', type: 'string' },
          { name: 'mint', type: 'publicKey' },
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'group',
            docs: ['`Pubkey::default()` when the lane is not linked.'],
            type: 'publicKey',
          },
          { name: 'classSource', type: { array: ['u8', 4] } },
          {
            name: 'outboundPaused',
            docs: [
              'Whether a transfer in each direction is paused at any level (group, chain, lane).',
            ],
            type: 'bool',
          },
          { name: 'inboundPaused', type: 'bool' },
          { name: 'lanePausedOutbound', type: 'bool' },
          { name: 'lanePausedInbound', type: 'bool' },
          { name: 'allowedFinalityConfig', type: { defined: 'FinalityConfig' } },
          { name: 'feeConfig', type: { option: { defined: 'TokenTransferFeeConfig' } } },
          {
            name: 'inboundRateLimit',
            docs: ['The buckets as of now under the configs the lane applies.'],
            type: { defined: 'RateLimiterObservation' },
          },
          { name: 'outboundRateLimit', type: { defined: 'RateLimiterObservation' } },
          { name: 'ftfInboundRateLimit', type: { option: { defined: 'RateLimiterObservation' } } },
          { name: 'ftfOutboundRateLimit', type: { option: { defined: 'RateLimiterObservation' } } },
          {
            name: 'extRevision',
            docs: ['The lane tail revision: 0 = the 2g rules until `migrate_lanes`, 1 = 2h.'],
            type: 'u8',
          },
          {
            name: 'typeSource',
            docs: [
              'The stored source of each policy type, by `PolicyType` index (0 inline, 1 the group record,',
              '`2..=5` named slot `n - 2`). Revision 0: RemotePool and DestOverhead follow Connection and',
              'Fee.',
            ],
            type: { array: ['u8', 6] },
          },
          {
            name: 'trustedPoolsSource',
            docs: [
              'The record whose pools the lane trusts while RemotePool is inline (same encoding; 0 none).',
            ],
            type: 'u8',
          },
          {
            name: 'ownPoolLegacy',
            docs: ["Bit `i`: the lane's own pool `i` may send legacy pool data."],
            type: 'u32',
          },
          {
            name: 'rateLimitProofSession',
            docs: ['The binding session that last counted this lane (G2 proof).'],
            type: 'u32',
          },
          {
            name: 'inlineHook',
            docs: [
              "The hooks of the lane's inline SECURITY (G3); applied only while SECURITY is inline.",
            ],
            type: { option: { defined: 'HookConfig' } },
          },
          {
            name: 'tokenPauseGroup',
            docs: [
              "The token's pause (G9) from the `State` tail: the group holding it (default: none) and the",
              'directions paused. Only lanes linked to that group apply it.',
            ],
            type: 'publicKey',
          },
          { name: 'tokenPausedOutbound', type: 'bool' },
          { name: 'tokenPausedInbound', type: 'bool' },
          {
            name: 'tokenDecimals',
            docs: [
              "The mint's decimals and the binding of the record the lane's RATE_LIMIT comes from (`None`",
              'when inline or unbound): a transfer needs them equal once bound, and bound after cutover.',
            ],
            type: 'u8',
          },
          { name: 'rateLimitDecimals', type: { option: 'u8' } },
          { name: 'parityCutover', type: 'bool' },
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
      name: 'LinkLanesParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'typeSource',
            docs: [
              "Per `PolicyType` (by `PolicyType::index`): 0 = the lane's own (inline) fields, 1 = the group",
              'default. Named policies are assigned after the link (`assign_lane_policies`).',
            ],
            type: { array: ['u8', 6] },
          },
          {
            name: 'allowLegacyFromOwnPools',
            docs: [
              'Every own pool of each lane may send legacy pool data (`own_pool_legacy`, G4); default',
              '`false`. `true` needs the `group_approver` even under open membership (Q8).',
            ],
            type: 'bool',
          },
        ],
      },
    },
    {
      name: 'LockOrBurnInV1',
      type: {
        kind: 'struct',
        fields: [
          { name: 'receiver', type: 'bytes' },
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'originalSender', type: 'publicKey' },
          { name: 'amount', type: 'u64' },
          { name: 'localToken', type: 'publicKey' },
          {
            name: 'msgTotalNonce',
            docs: [
              "DEPRECATED. The onramp's full nonce for this message, keyed by `original_sender` and",
              '`remote_chain_selector`. Still populated with a real value by the 1.6 onramp',
              "(`ccip-router`'s `instructions_v1/v1/onramp.rs`), but hard-coded to `0` by `ccip_send_v2`,",
              'which no longer tracks per-sender nonces.',
              '',
              'The only pool that reads it is `cctp-token-pool`, which uses it as a PDA seed for the',
              "`cctp_message_sent_event` account (see that program's `lib.rs` and `derive.rs`). A constant",
              '`0` would therefore collide across messages — so the `0` is only sound because a CCTP v1 pool',
              'can never be reached from `ccip_send_v2`:',
              '',
              '- CCTP and Lombard are the only v1 pools that set `implements_account_resolution`.',
              "- `TokenTransferContext::new` (the router's `instructions/common.rs`) verifies the",
              '`TokenAdminRegistry` PDA and then rejects `interface_version == 1` &&',
              '`implements_account_resolution` with `UnsupportedPoolV1ResolutionOnLaneV2`. That runs in',
              '`ccip_send_v2` before any pool CPI, so it is the authoritative gate; the account-resolution',
              'stage (`ccip_send/resolve_accounts/token_transfer_static.rs`) rejects the same combination',
              'earlier, but is only advisory since callers can build the transaction themselves.',
              '- `set_pool_interface_implementation` additionally refuses to register',
              '`implements_account_resolution` below `interface_version` 2. The runtime check still',
              'matters because registries migrated from 1.6 can carry the v1/resolution combination.',
              '',
              'Removing the field outright is a breaking change to the v1 pool interface, so it stays until',
              'the 1.6 lane is retired. Anything that starts consuming it must not assume it is meaningful',
              'on the v2 lane.',
            ],
            type: 'u64',
          },
        ],
      },
    },
    {
      name: 'LockOrBurnInV2',
      type: {
        kind: 'struct',
        fields: [
          { name: 'receiver', type: 'bytes' },
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'originalSender', type: 'publicKey' },
          { name: 'amount', type: 'u64' },
          { name: 'localToken', type: 'publicKey' },
          { name: 'requestedFinalityConfig', type: { defined: 'FinalityConfig' } },
          { name: 'tokenArgs', type: 'bytes' },
        ],
      },
    },
    {
      name: 'LockOrBurnOutV1',
      type: {
        kind: 'struct',
        fields: [
          { name: 'destTokenAddress', type: { defined: 'RemoteAddress' } },
          { name: 'destPoolData', type: 'bytes' },
        ],
      },
    },
    {
      name: 'LockOrBurnOutV2',
      type: {
        kind: 'struct',
        fields: [
          { name: 'destTokenAddress', type: { defined: 'RemoteAddress' } },
          { name: 'destPoolData', type: 'bytes' },
          { name: 'destTokenAmount', type: 'u64' },
        ],
      },
    },
    {
      name: 'MemberLaneInlineUpdate',
      docs: ['One inline record of a linked lane.'],
      type: {
        kind: 'enum',
        variants: [
          { name: 'Remote', fields: [{ defined: 'RemoteConfig' }] },
          {
            name: 'RateLimits',
            fields: [
              { name: 'inbound', type: { defined: 'RateLimitConfig' } },
              { name: 'outbound', type: { defined: 'RateLimitConfig' } },
            ],
          },
          {
            name: 'FtfRateLimits',
            fields: [
              { name: 'inbound', type: { defined: 'RateLimitConfig' } },
              { name: 'outbound', type: { defined: 'RateLimitConfig' } },
            ],
          },
          {
            name: 'ConfigV2',
            fields: [
              { name: 'allowedFinalityConfig', type: { defined: 'FinalityConfig' } },
              { name: 'tokenTransferFeeConfig', type: { defined: 'TokenTransferFeeConfig' } },
              { name: 'ccvConfig', type: { defined: 'CCVConfig' } },
            ],
          },
          {
            name: 'RemotePools',
            fields: [
              { name: 'pools', type: { vec: { defined: 'InlineRemotePool' } } },
              { name: 'trustedPoolsSource', type: 'u8' },
            ],
          },
          {
            name: 'RateLimitBucket',
            fields: [
              { name: 'direction', type: { defined: 'MessageDirection' } },
              { name: 'fastFinality', type: 'bool' },
              { name: 'config', type: { defined: 'RateLimitConfig' } },
            ],
          },
          {
            name: 'SecurityHooks',
            fields: [
              { name: 'allowlist', type: { option: 'publicKey' } },
              { name: 'blocklist', type: { option: 'publicKey' } },
            ],
          },
          {
            name: 'SecurityPolicyEngine',
            fields: [
              { name: 'engine', type: { option: { defined: 'PolicyEngineConfig' } } },
              { name: 'skipDetach', type: 'bool' },
            ],
          },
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
      name: 'MigrateLanesParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'recordCount',
            docs: [
              'How many leading remaining accounts are named `PolicyChainRecord`s (writable): the records',
              "of this chain the batch's lanes reach (each at least the one their `CONNECTION` and `FEE`",
              'come from, when named).',
            ],
            type: 'u8',
          },
        ],
      },
    },
    {
      name: 'MigrateRecordsParams',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'policyId',
            docs: [
              "`None`: the group's chain records. `Some(id)`: the named policy `id` (its `Policy` is the",
              'first remaining account, then its chain records).',
            ],
            type: { option: 'u32' },
          },
        ],
      },
    },
    {
      name: 'NestedResolveAccountsParams',
      docs: [
        'Resolution parameters used by nested resolvers. Rather than the full ix_data and a metadata',
        'field, they have an opaque `cpi_resolution_inputs` field that doubles as both. The caller',
        'of the nested resolution is responsible for correctly encoding it by consulting',
        'the documentation.',
      ],
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'caller',
            docs: ['The account expected to sign the final instruction being resolved.'],
            type: 'publicKey',
          },
          {
            name: 'callerProgram',
            docs: [
              'The program ID that derived `caller` and is driving this resolution (the router on the',
              'send side, the offramp on the execute side).',
            ],
            type: 'publicKey',
          },
          {
            name: 'cpiResolutionInputs',
            docs: [
              'Will be deserialized into a type the nested resolver understands. For what to',
              "send in the first stage of nested resolution, consult the nested resolver's documentation.",
            ],
            type: 'bytes',
          },
        ],
      },
    },
    {
      name: 'NestedResolveAccountsResponse',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'askAgainWith',
            docs: [
              'In the next resolution round, call the resolution method',
              'including these accounts (all read-only).',
            ],
            type: { vec: 'publicKey' },
          },
          {
            name: 'accountsToSave',
            docs: [
              'Append these accounts to a separate accumulator list. Once',
              '`next_ix_discriminator` is empty, this accumulated list',
              'contains all accounts for the instruction of interest.',
            ],
            type: { vec: { defined: 'ccip_common::resolution::CcipAccountMeta' } },
          },
          {
            name: 'lookupTablesToSave',
            docs: [
              'Append these lookup tables to a separate accumulator list.',
              'Once resolution is complete, the accumulated list contains all',
              'LUTs that the instruction of interest can use.',
            ],
            type: { vec: 'publicKey' },
          },
          {
            name: 'nextCpiResolutionInputs',
            docs: ['If nonempty, perform another resolution stage with these inputs.'],
            type: 'bytes',
          },
        ],
      },
    },
    {
      name: 'ObserveGroupRoleParams',
      docs: ['`observe_group_role`: the role whose holders are returned.'],
      type: { kind: 'struct', fields: [{ name: 'role', type: { defined: 'GroupRole' } }] },
    },
    {
      name: 'ObserveLaneGroupParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'mint', type: 'publicKey' },
        ],
      },
    },
    {
      name: 'PauseDirection',
      docs: [
        'The directions `set_token_pause` writes (EVM `pauseTokens` / `unpauseTokens` direction).',
      ],
      type: {
        kind: 'enum',
        variants: [{ name: 'Outbound' }, { name: 'Inbound' }, { name: 'Both' }],
      },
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
      name: 'Policy',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'bump', type: 'u8' },
          { name: 'group', type: 'publicKey' },
          { name: 'policyId', type: 'u32' },
          {
            name: 'classes',
            docs: [
              'One bit per `PolicyClass` (`PolicyClass::bit`) the policy carries. Lanes may take only',
              'these classes from it, and only these sections are written.',
            ],
            type: 'u16',
          },
          { name: 'defaultPolicy', type: { defined: 'PolicySections' } },
          {
            name: 'securityGeneration',
            docs: [
              "The group's `security_generation` this policy's SECURITY default was last reset or written in.",
            ],
            type: 'u32',
          },
          {
            name: 'rateLimitDecimals',
            docs: [
              'Version 2: the rate-limit decimals binding of a policy carrying RATE_LIMIT (G2).',
            ],
            type: 'u8',
          },
          { name: 'rateLimitDecimalsSet', type: 'bool' },
          { name: 'reserved', type: { array: ['u8', 58] } },
          {
            name: 'chainSelectors',
            docs: [
              'Chains the policy has a `PolicyChainRecord` for. A policy with records cannot be closed',
              '(`PolicyHasRecords`); policy-wide writes take all of them.',
            ],
            type: { vec: 'u64' },
          },
        ],
      },
    },
    {
      name: 'PolicyChainParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'policyId', type: 'u32' },
          { name: 'remoteChainSelector', type: 'u64' },
        ],
      },
    },
    {
      name: 'PolicyChainRecord',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'bump', type: 'u8' },
          { name: 'policy', type: 'publicKey' },
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'group', type: 'publicKey' },
          {
            name: 'classes',
            docs: ["Copied from the policy at creation (fixed for the policy's life)."],
            type: 'u16',
          },
          { name: 'inheritsDefault', type: 'u16' },
          {
            name: 'laneRefCount',
            docs: [
              'Lanes referencing this record for any class. A record in use cannot be closed',
              '(`PolicyInUse`).',
            ],
            type: 'u32',
          },
          { name: 'sections', type: { defined: 'PolicySections' } },
          {
            name: 'poolDataDemand',
            docs: ["What the referencing lanes need from `sections`' pool-data settings."],
            type: { defined: 'PoolDataDemand' },
          },
          {
            name: 'securityGeneration',
            docs: [
              "The group's `security_generation` this record's SECURITY section was last reset or written",
              'in; an older one fails transfers closed (review 2d S3).',
            ],
            type: 'u32',
          },
          {
            name: 'rateLimitDecimals',
            docs: ["Mirror of the policy's rate-limit decimals binding (G2)."],
            type: 'u8',
          },
          { name: 'rateLimitDecimalsSet', type: 'bool' },
          {
            name: 'bindingSession',
            docs: ['See `GroupChainPolicy::binding_session` and the counters after it.'],
            type: 'u32',
          },
          { name: 'bindingProved', type: 'u32' },
          { name: 'bindingStranded', type: 'u32' },
          { name: 'reserved', type: { array: ['u8', 45] } },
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
      name: 'PolicyIdParams',
      type: { kind: 'struct', fields: [{ name: 'policyId', type: 'u32' }] },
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
      name: 'PolicySections',
      docs: [
        "One value per policy class: a group's default record (EVM's selector-0 record) and each of its",
        'chain records.',
      ],
      type: {
        kind: 'struct',
        fields: [
          { name: 'connection', type: { defined: 'ConnectionPolicy' } },
          { name: 'fee', type: { defined: 'FeePolicy' } },
          { name: 'rateLimit', type: { defined: 'RateLimitPolicy' } },
          { name: 'security', type: { defined: 'SecurityPolicy' } },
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
    {
      name: 'PoolChainConfigObservation',
      docs: ['Per-remote-chain configuration of a token pool, as observed by off-chain consumers.'],
      type: {
        kind: 'struct',
        fields: [
          { name: 'observationVersion', type: 'u16' },
          { name: 'typeVersion', type: 'string' },
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'mint', type: 'publicKey' },
          {
            name: 'remoteTokenAddress',
            docs: ['Token address on the remote chain, as raw bytes.'],
            type: 'bytes',
          },
          { name: 'remoteDecimals', type: 'u8' },
          {
            name: 'remotePoolAddresses',
            docs: [
              'Pool addresses on the remote chain, as raw bytes. More than one entry means earlier pool',
              'versions are still accepted as sources.',
            ],
            type: { vec: 'bytes' },
          },
          { name: 'inboundRateLimit', type: { defined: 'RateLimiterObservation' } },
          { name: 'outboundRateLimit', type: { defined: 'RateLimiterObservation' } },
        ],
      },
    },
    {
      name: 'PoolChainConfigOverrideObservation',
      docs: [
        'Per-remote-chain, per-override-type rate limit override of a token pool, as observed by',
        'off-chain consumers.',
        '',
        'Override PDAs are optional: when a lane has no override of the requested type, the observing',
        'instruction fails, which callers can read as "not overridden".',
      ],
      type: {
        kind: 'struct',
        fields: [
          { name: 'observationVersion', type: 'u16' },
          { name: 'typeVersion', type: 'string' },
          { name: 'version', type: 'u8' },
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'mint', type: 'publicKey' },
          {
            name: 'overrideType',
            docs: ['Which flavour of transfer this override applies to (e.g. fast transfers).'],
            type: { defined: 'PoolChainConfigOverrideType' },
          },
          { name: 'inboundRateLimit', type: { defined: 'RateLimiterObservation' } },
          { name: 'outboundRateLimit', type: { defined: 'RateLimiterObservation' } },
        ],
      },
    },
    { name: 'PoolChainConfigOverrideType', type: { kind: 'enum', variants: [{ name: 'FTF' }] } },
    {
      name: 'PoolChainConfigV2Observation',
      docs: [
        'Per-remote-chain CCIP 2.0 configuration of a token pool, as observed by off-chain consumers.',
      ],
      type: {
        kind: 'struct',
        fields: [
          { name: 'observationVersion', type: 'u16' },
          { name: 'typeVersion', type: 'string' },
          { name: 'version', type: 'u8' },
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'mint', type: 'publicKey' },
          {
            name: 'thresholdAmount',
            docs: [
              'Transfer amount above which the threshold CCVs are additionally required. Zero disables the',
              'threshold lists.',
            ],
            type: 'u64',
          },
          { name: 'outboundCcvs', type: { vec: 'publicKey' } },
          { name: 'thresholdOutboundCcvs', type: { vec: 'publicKey' } },
          { name: 'inboundCcvs', type: { vec: 'publicKey' } },
          { name: 'thresholdInboundCcvs', type: { vec: 'publicKey' } },
          {
            name: 'allowedFinalityConfig',
            docs: ['Allowed finality policy for outbound (lock_or_burn) transfers on this lane.'],
            type: { defined: 'FinalityConfig' },
          },
        ],
      },
    },
    {
      name: 'PoolConfig',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'selfServedAllowed', type: 'bool' },
          { name: 'router', type: 'publicKey' },
          { name: 'rmnRemote', type: 'publicKey' },
        ],
      },
    },
    {
      name: 'PoolDataDemand',
      docs: [
        "What a chain record's member lanes need from its pool-data settings, counted at link, unlink,",
        'init and `set_lane_pool_data` (see [`PolicySections::validate_pool_data_fee`]). Members that',
        "take `CONNECTION` from the record without a UID are covered by the record's own format.",
      ],
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'feeInlineLong',
            docs: [
              'Members with DestOverhead from the record, an inline RemotePool sending the long format and',
              'no UID (2g: `FEE` and `CONNECTION`).',
            ],
            type: 'u32',
          },
          {
            name: 'feeUid',
            docs: ['Members with DestOverhead from the record and a UID (always the long format).'],
            type: 'u32',
          },
          {
            name: 'connectionUid',
            docs: ['Members with RemotePool from the record and a UID.'],
            type: 'u32',
          },
        ],
      },
    },
    {
      name: 'PoolDataFormat',
      docs: ['The remote pool data a lane emits on send.'],
      type: { kind: 'enum', variants: [{ name: 'Legacy32' }, { name: 'Long' }] },
    },
    {
      name: 'PoolStateObservation',
      docs: [
        'Per-mint configuration of a token pool, as observed by off-chain consumers.',
        '',
        'The allow list is reported as a count only, as its size is unbounded by configuration.',
      ],
      type: {
        kind: 'struct',
        fields: [
          { name: 'observationVersion', type: 'u16' },
          { name: 'typeVersion', type: 'string' },
          { name: 'version', type: 'u8' },
          { name: 'tokenProgram', type: 'publicKey' },
          { name: 'mint', type: 'publicKey' },
          { name: 'decimals', type: 'u8' },
          { name: 'poolSigner', type: 'publicKey' },
          { name: 'poolTokenAccount', type: 'publicKey' },
          { name: 'owner', type: 'publicKey' },
          { name: 'proposedOwner', type: 'publicKey' },
          { name: 'rateLimitAdmin', type: 'publicKey' },
          { name: 'router', type: 'publicKey' },
          { name: 'routerOnrampAuthority', type: 'publicKey' },
          { name: 'rmnRemote', type: 'publicKey' },
          {
            name: 'rebalancer',
            docs: [
              'Rebalancer, only meaningful for lock/release pools. The default pubkey means rebalancing is',
              'not allowed.',
            ],
            type: 'publicKey',
          },
          { name: 'listEnabled', type: 'bool' },
          { name: 'allowListCount', type: 'u32' },
        ],
      },
    },
    {
      name: 'ProtocolAmount',
      docs: [
        'CCIP 2.0 compatible cross-chain amount representation (u256 in big-endian bytes, based',
        'on abi.encodePacked)',
      ],
      type: { kind: 'struct', fields: [{ name: 'beBytes', type: { array: ['u8', 32] } }] },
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
      name: 'RateLimitTokenBucket',
      type: {
        kind: 'struct',
        fields: [
          { name: 'tokens', type: 'u64' },
          { name: 'lastUpdated', type: 'u64' },
          { name: 'cfg', type: { defined: 'RateLimitConfig' } },
        ],
      },
    },
    {
      name: 'RateLimiterObservation',
      docs: ['State of one rate limiter bucket, as of the moment of observation.'],
      type: {
        kind: 'struct',
        fields: [
          { name: 'isEnabled', type: 'bool' },
          { name: 'capacity', type: 'u64' },
          { name: 'rate', type: 'u64' },
          {
            name: 'tokens',
            docs: [
              'Tokens available now: the stored balance plus the refill accrued since the bucket was last',
              "touched, capped at `capacity`. This is the value EVM's `getCurrent*RateLimiterState`",
              'returns, not the raw stored balance.',
            ],
            type: 'u64',
          },
          {
            name: 'lastUpdated',
            docs: [
              'Timestamp the `tokens` value corresponds to (the observation time, for an enabled bucket).',
            ],
            type: 'u64',
          },
        ],
      },
    },
    {
      name: 'ReleaseOrMintInV1',
      type: {
        kind: 'struct',
        fields: [
          { name: 'originalSender', type: { defined: 'RemoteAddress' } },
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'receiver', type: 'publicKey' },
          { name: 'amount', type: { array: ['u8', 32] } },
          { name: 'localToken', type: 'publicKey' },
          {
            name: 'sourcePoolAddress',
            docs: [
              '@dev WARNING: sourcePoolAddress should be checked prior to any processing of funds. Make sure it matches the',
              'expected pool address for the given remoteChainSelector.',
            ],
            type: { defined: 'RemoteAddress' },
          },
          { name: 'sourcePoolData', type: 'bytes' },
          {
            name: 'offchainTokenData',
            docs: ['@dev WARNING: offchainTokenData is untrusted data.'],
            type: 'bytes',
          },
        ],
      },
    },
    {
      name: 'ReleaseOrMintInV2',
      type: {
        kind: 'struct',
        fields: [
          { name: 'originalSender', type: { defined: 'RemoteAddress' } },
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'receiver', type: 'publicKey' },
          { name: 'amount', type: { defined: 'ProtocolAmount' } },
          { name: 'localToken', type: 'publicKey' },
          { name: 'sourcePoolAddress', type: { defined: 'RemoteAddress' } },
          { name: 'sourcePoolData', type: 'bytes' },
          { name: 'requestedFinalityConfig', type: { defined: 'FinalityConfig' } },
          { name: 'receiverUsage', type: { defined: 'SVMTokenReceiverUsage' } },
        ],
      },
    },
    {
      name: 'ReleaseOrMintOutV1',
      type: { kind: 'struct', fields: [{ name: 'destinationAmount', type: 'u64' }] },
    },
    {
      name: 'ReleaseOrMintOutV2',
      type: { kind: 'struct', fields: [{ name: 'destinationAmount', type: 'u64' }] },
    },
    {
      name: 'RemoteAddress',
      type: { kind: 'struct', fields: [{ name: 'address', type: 'bytes' }] },
    },
    {
      name: 'RemoteConfig',
      type: {
        kind: 'struct',
        fields: [
          { name: 'poolAddresses', type: { vec: { defined: 'RemoteAddress' } } },
          { name: 'tokenAddress', type: { defined: 'RemoteAddress' } },
          { name: 'decimals', type: 'u8' },
        ],
      },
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
      name: 'RemoveGroupChainParams',
      type: { kind: 'struct', fields: [{ name: 'remoteChainSelector', type: 'u64' }] },
    },
    {
      name: 'RenounceGroupRoleParams',
      docs: ['`renounce_role`: the signer gives up `role` (OpenZeppelin `renounceRole`).'],
      type: { kind: 'struct', fields: [{ name: 'role', type: { defined: 'GroupRole' } }] },
    },
    {
      name: 'ResetLaneBucketsParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'policyId',
            docs: [
              "`None`: lanes on the group default's RATE_LIMIT. `Some`: lanes on this named policy's, whose",
              'chain record is then the first remaining account (review 2d N2).',
            ],
            type: { option: 'u32' },
          },
        ],
      },
    },
    {
      name: 'ResetPolicySecurityParams',
      type: { kind: 'struct', fields: [{ name: 'policyId', type: 'u32' }] },
    },
    {
      name: 'SVMTokenReceiverUsage',
      type: {
        kind: 'enum',
        variants: [
          { name: 'DeriveAtaAndCreate' },
          { name: 'DeriveAtaDontCreate' },
          { name: 'UseAsIs' },
        ],
      },
    },
    {
      name: 'ScheduleGroupCcvsParams',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'remoteChainSelector',
            docs: [
              "`None`: the default (the group's, or the named policy's), written into every chain record",
              "that follows it for `SECURITY` (as remaining accounts: all the group's chain records; for a",
              'named policy, the `Policy` account first, then all its chain records). `Some`: that chain',
              'record only (the one remaining account), which then stops following the default.',
            ],
            type: { option: 'u64' },
          },
          {
            name: 'policyId',
            docs: [
              "`None`: the group's own security policy. `Some`: the group's named policy with this id,",
              'which must carry `SECURITY`.',
            ],
            type: { option: 'u32' },
          },
          { name: 'outbound', type: { vec: 'publicKey' } },
          { name: 'inbound', type: { vec: 'publicKey' } },
          {
            name: 'activatesAt',
            docs: ['Must be at least `Group.min_ccv_activation_delay` seconds from now.'],
            type: 'i64',
          },
        ],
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
            name: 'reservedCcvMode',
            docs: [
              'Reserved, always 0. Laid out since 2a for a "live" CCV mode (reading the record from the',
              "router's pool extras), which is out of scope: kept as a byte so records already written on",
              'Devnet decode unchanged.',
            ],
            type: 'u8',
          },
          { name: 'allowDroppingDefaultCcvs', type: 'bool' },
          { name: 'hook', type: { option: { defined: 'HookConfig' } } },
        ],
      },
    },
    {
      name: 'SetAllowDroppingDefaultCcvsParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: { option: 'u64' } },
          { name: 'policyId', type: { option: 'u32' } },
          { name: 'allow', type: 'bool' },
        ],
      },
    },
    {
      name: 'SetChainConfigOverrideRateLimitParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'mint', type: 'publicKey' },
          { name: 'overrideType', type: { defined: 'PoolChainConfigOverrideType' } },
          { name: 'inbound', type: { defined: 'RateLimitConfig' } },
          { name: 'outbound', type: { defined: 'RateLimitConfig' } },
        ],
      },
    },
    {
      name: 'SetChainConfigV2Params',
      type: {
        kind: 'struct',
        fields: [
          { name: 'mint', type: 'publicKey' },
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'allowedFinalityConfig',
            docs: [
              'Allowed finality policy for outbound (lock_or_burn) transfers on this lane.',
              '`WAIT_FOR_FINALITY` (zero) permits only full-finality transfers.',
            ],
            type: { defined: 'FinalityConfig' },
          },
          { name: 'tokenTransferFeeConfig', type: { defined: 'TokenTransferFeeConfig' } },
          { name: 'ccvConfig', type: { defined: 'CCVConfig' } },
        ],
      },
    },
    {
      name: 'SetGroupChainLanesParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'mode', type: { defined: 'GroupLaneMode' } },
          {
            name: 'drivenLanesPaused',
            docs: [
              "Pause the chain's group-driven lanes (both directions). Required when enabling from `Off`.",
            ],
            type: 'bool',
          },
          {
            name: 'bitmapWrite',
            docs: ['Applied first: a raw overwrite of the subset bitmap (bulk changes).'],
            type: { option: { defined: 'SubsetBitmapWrite' } },
          },
          {
            name: 'remove',
            docs: ['Member indices removed from the subset, then those added.'],
            type: { vec: 'u32' },
          },
          { name: 'add', type: { vec: 'u32' } },
        ],
      },
    },
    {
      name: 'SetGroupChainPauseParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'pausedOutbound', type: 'bool' },
          { name: 'pausedInbound', type: 'bool' },
        ],
      },
    },
    {
      name: 'SetGroupChainPolicyParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'section',
            docs: [
              'Written to the chain record, which stops following the default for that class.',
            ],
            type: { defined: 'PolicySection' },
          },
        ],
      },
    },
    {
      name: 'SetGroupDefaultParams',
      type: { kind: 'struct', fields: [{ name: 'section', type: { defined: 'PolicySection' } }] },
    },
    {
      name: 'SetGroupPauseParams',
      type: { kind: 'struct', fields: [{ name: 'paused', type: 'bool' }] },
    },
    {
      name: 'SetGroupSettingsParams',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'maxBpsFee',
            docs: [
              "Can only be lowered, and not below a BPS fee any of the group's records charges. Lowering it",
              'takes every chain record (writable): each mirrors the cap, which the transfer path enforces',
              'on named FEE policies too.',
            ],
            type: 'u16',
          },
          { name: 'openMembership', type: 'bool' },
          {
            name: 'minCcvActivationDelay',
            docs: [
              "Minimum notice, in seconds, for a scheduled CCV change (the owner's emergency activation",
              'is not bound by it). `None` leaves it, and any pending decrease, as they are.',
            ],
            type: { option: 'u64' },
          },
          {
            name: 'hookLookupTable',
            docs: [
              "The group's hook lookup table (`Group.hook_lookup_table`); `None` leaves it,",
              '`Some(Pubkey::default())` clears it. Any other table must be an active address lookup table,',
              'passed as the last remaining account (review 2e fixes R2); a frozen one (no authority) cannot',
              'be closed under the group.',
            ],
            type: { option: 'publicKey' },
          },
        ],
      },
    },
    {
      name: 'SetHookConfigParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: { option: 'u64' } },
          { name: 'policyId', type: { option: 'u32' } },
          {
            name: 'allowlist',
            docs: ['An enabled allowlist of this group (passed as `allowlist`), or none.'],
            type: { option: 'publicKey' },
          },
          {
            name: 'blocklist',
            docs: ['Any blocklist (passed as `blocklist`), or none.'],
            type: { option: 'publicKey' },
          },
        ],
      },
    },
    {
      name: 'SetLanePauseParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'mint', type: 'publicKey' },
          { name: 'pausedOutbound', type: 'bool' },
          { name: 'pausedInbound', type: 'bool' },
        ],
      },
    },
    {
      name: 'SetLanePoolDataParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'mint', type: 'publicKey' },
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'poolDataFormat',
            docs: [
              'The pool data the lane sends while its CONNECTION class is inline: `Legacy32` toward',
              'standard pools, `Long` toward EVM MultiTokenPools.',
            ],
            type: { defined: 'PoolDataFormat' },
          },
          {
            name: 'uid',
            docs: [
              'Factory UID: sent as additional pool data with the long format, and required of inbound',
              'long pool data.',
            ],
            type: { option: { array: ['u8', 32] } },
          },
        ],
      },
    },
    {
      name: 'SetMemberLaneInlineParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'mint', type: 'publicKey' },
          { name: 'remoteChainSelector', type: 'u64' },
          { name: 'update', type: { defined: 'MemberLaneInlineUpdate' } },
        ],
      },
    },
    {
      name: 'SetMemberRemoteTokensParams',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'rentReceiver',
            docs: ["`Some` replaces the members' rent receiver."],
            type: { option: 'publicKey' },
          },
          {
            name: 'members',
            docs: [
              "Replaces each member's remote tokens, in remaining-account order. Removing a chain is the",
              "token owner's opt-out of it: its lane can then be closed by anyone and is not re-created.",
            ],
            type: { vec: { defined: 'JoinGroupEntry' } },
          },
        ],
      },
    },
    {
      name: 'SetPolicyDefaultParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'policyId', type: 'u32' },
          { name: 'section', type: { defined: 'PolicySection' } },
        ],
      },
    },
    {
      name: 'SetPolicyEngineParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: { option: 'u64' } },
          { name: 'policyId', type: { option: 'u32' } },
          { name: 'engine', type: { option: { defined: 'PolicyEngineConfig' } } },
          {
            name: 'skipDetach',
            docs: [
              'Do not call `detach` on the engine being replaced (Solana cannot catch a failed CPI, so this',
              "is EVM's `setPolicyEngineAllowFailedDetach` as an explicit, evented choice).",
            ],
            type: 'bool',
          },
          {
            name: 'recordCount',
            docs: [
              "The leading remaining accounts that are the target's security records. After them, in any",
              "order: the group's hook authority, and the program and static accounts of the new engine",
              '(if any) and of the replaced one (unless `skip_detach`).',
            ],
            type: 'u8',
          },
        ],
      },
    },
    {
      name: 'SetPolicyRateLimitBucketParams',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'remoteChainSelector',
            docs: [
              "`None`: the default (of the group, or of the policy); `Some`: that chain's record.",
            ],
            type: { option: 'u64' },
          },
          {
            name: 'policyId',
            docs: ["`None`: the group's; `Some(id)`: the named policy `id`'s."],
            type: { option: 'u32' },
          },
          { name: 'direction', type: { defined: 'MessageDirection' } },
          {
            name: 'fastFinality',
            docs: ['The FTF bucket of `direction` instead of its default bucket.'],
            type: 'bool',
          },
          { name: 'config', type: { defined: 'RateLimitConfig' } },
        ],
      },
    },
    {
      name: 'SetRateLimitDecimalsParams',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'policyId',
            docs: [
              "`None`: the group's records. `Some(id)`: the named policy `id` (it must carry RATE_LIMIT).",
            ],
            type: { option: 'u32' },
          },
          { name: 'step', type: { defined: 'BindingStep' } },
        ],
      },
    },
    {
      name: 'SetTokenPauseParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'direction', type: { defined: 'PauseDirection' } },
          { name: 'paused', type: 'bool' },
        ],
      },
    },
    {
      name: 'State',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'config', type: { defined: 'BaseConfig' } },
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
      name: 'SyncGroupCcvsParams',
      type: { kind: 'struct', fields: [{ name: 'remoteChainSelector', type: 'u64' }] },
    },
    {
      name: 'SyncPolicyCcvsParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'policyId', type: 'u32' },
          { name: 'remoteChainSelector', type: 'u64' },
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
      name: 'TransferGroupOwnershipParams',
      type: { kind: 'struct', fields: [{ name: 'proposedOwner', type: 'publicKey' }] },
    },
    {
      name: 'TransferListAdminParams',
      type: { kind: 'struct', fields: [{ name: 'proposedAdmin', type: 'publicKey' }] },
    },
    {
      name: 'UnlinkLanesParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'recordCount',
            docs: [
              'The leading remaining accounts that are named policy chain records (writable): every record',
              'the lanes of the batch reference. Their references are released first (review 2d S1).',
            ],
            type: 'u8',
          },
        ],
      },
    },
    {
      name: 'base_token_pool::v1::CcipAccountMeta',
      type: {
        kind: 'struct',
        fields: [
          { name: 'pubkey', type: 'publicKey' },
          { name: 'isSigner', type: 'bool' },
          { name: 'isWritable', type: 'bool' },
        ],
      },
    },
    {
      name: 'ccip_common::resolution::CcipAccountMeta',
      type: {
        kind: 'struct',
        fields: [
          { name: 'pubkey', type: 'publicKey' },
          { name: 'isSigner', type: 'bool' },
          { name: 'isWritable', type: 'bool' },
        ],
      },
    },
  ],
  errors: [
    { code: 6000, name: 'InvalidMultisig', msg: 'Invalid Multisig Mint' },
    { code: 6001, name: 'MintAuthorityAlreadySet', msg: 'Mint Authority already set' },
    { code: 6002, name: 'FixedMintToken', msg: 'Token with no Mint Authority' },
    { code: 6003, name: 'UnsupportedTokenProgram', msg: 'Unsupported Token Program' },
    {
      code: 6004,
      name: 'InvalidToken2022Multisig',
      msg: 'Invalid Multisig Account Data for Token 2022',
    },
    {
      code: 6005,
      name: 'InvalidSPLTokenMultisig',
      msg: 'Invalid Multisig Account Data for SPL Token',
    },
    {
      code: 6006,
      name: 'PoolSignerNotInMultisig',
      msg: 'Token Pool Signer PDA must be m times a signer of the Multisig',
    },
    {
      code: 6007,
      name: 'MultisigMustHaveAtLeastTwoSigners',
      msg: 'Multisig must have at least 2 valid signers',
    },
    {
      code: 6008,
      name: 'MultisigMustHaveMoreThanOneSigner',
      msg: 'Multisig must have more than one required signer',
    },
    { code: 6009, name: 'InvalidMultisigOwner', msg: 'Multisig Owner must match Token Program ID' },
    {
      code: 6010,
      name: 'InvalidMultisigThreshold',
      msg: 'Invalid multisig threshold: required signatures cannot exceed total signers',
    },
    {
      code: 6011,
      name: 'InvalidMultisigThresholdTooHigh',
      msg: 'Invalid multisig m: required signatures cannot exceed the available for outside signers',
    },
  ],
}
