/**
 * TEST-ONLY. Anchor 0.29 IDL of `test_policy_engine` (the reference and mock policy engine of the
 * pool-groups program: deny list, amount, volume and post-fee caps, and the pool-data provider with
 * the `0x01` marker, erase, omit-marker and foreign-return-data modes), for the provider fork tests
 * (design S9 §5.2 step 8) and the 2i-c post-fee checks (UD-1).
 *
 * From the pool-groups fork of smartcontractkit/chainlink-ccip-solana@7915cf6 (= 8468bcc but one Go test; branch
 * solana-groups-2i-c), contracts/target/idl/test_policy_engine.json, with the S0 converter (every
 * instruction and account discriminator checked); regenerate rather than edit. 2i-c adds
 * `CheckTransferParams.amountPostFee` (`option<u64>`, last), `RulesExt.postFeeCap` (`u64`, last;
 * in force on rules version 2) and `PostFeeCapExceeded` (6015). The Devnet engine is
 * 6iuNYxUmSvhJUpr7foLyPAeVGK9gbbzUVeMXcYoSxkdb (the IDL's `address` is the upstream id). Never part
 * of the SDK.
 */
export type TestPolicyEngine = {
  version: '2.1.0'
  name: 'test_policy_engine'
  instructions: [
    {
      name: 'attach'
      accounts: [
        { name: 'poolAuthority'; isMut: false; isSigner: true },
        { name: 'rules'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'EngineAttachParams' } }]
    },
    {
      name: 'checkTransfer'
      docs: [
        'Denies (reverts) a transfer by its local party, its amount or the volume seen; as a',
        'provider, returns pool data on send and validates it on receive.',
      ]
      accounts: [
        { name: 'poolAuthority'; isMut: false; isSigner: true },
        { name: 'rules'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'CheckTransferParams' } }]
    },
    {
      name: 'detach'
      accounts: [
        { name: 'poolAuthority'; isMut: false; isSigner: true },
        { name: 'rules'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'EngineAttachParams' } }]
    },
    {
      name: 'getRemoteToken'
      docs: [
        'a11 provider (`get_remote_token`): returns `ext.remote_token_answer` as is (none: no',
        'return data). Statics: the rules account.',
      ]
      accounts: [{ name: 'rules'; isMut: false; isSigner: false }]
      args: [{ name: 'Query'; type: { defined: 'RemoteTokenQuery' } }]
    },
    {
      name: 'initRules'
      docs: ['Creates a rules account; the signer becomes its admin.']
      accounts: [
        { name: 'rules'; isMut: true; isSigner: false },
        { name: 'admin'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'params'; type: { defined: 'InitRulesParams' } }]
    },
    {
      name: 'isBlocked'
      docs: [
        'a12 external list (`is_blocked`): the rules account is the list. An address is blocked',
        "when `ext.blocked` holds its bytes (a Solana key, or a remote party's raw bytes or EVM",
        'form). Answers `[0x01, count, bitmap]`; `ext.list_answer_override` replaces the answer.',
      ]
      accounts: [{ name: 'rules'; isMut: false; isSigner: false }]
      args: [{ name: 'query'; type: { defined: 'BlocklistQuery' } }]
    },
    {
      name: 'noop'
      docs: ['Does nothing (the `erase_return_data` call: it sets no return data).']
      accounts: []
      args: []
    },
    {
      name: 'reassign'
      docs: [
        'Hands the rules account to `new_owner` (admin only; tests of a list whose owner changed,',
        'review 30-A MA-3): its data is zeroed first, as the runtime requires.',
      ]
      accounts: [
        { name: 'rules'; isMut: true; isSigner: false },
        { name: 'admin'; isMut: false; isSigner: true },
      ]
      args: [{ name: 'newOwner'; type: 'publicKey' }]
    },
    {
      name: 'setExt'
      docs: [
        "Replaces the rules' increment-2i settings (admin only; the scoped latch is kept unless",
        '`ext.scoped_latch` sets it); grows a rules account written before them.',
      ]
      accounts: [
        { name: 'rules'; isMut: true; isSigner: false },
        { name: 'admin'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'ext'; type: { defined: 'RulesExt' } }]
    },
    {
      name: 'setProvider'
      docs: [
        "Replaces the rules' pool-data provider settings (admin only); grows a rules account written",
        'before them.',
      ]
      accounts: [
        { name: 'rules'; isMut: true; isSigner: false },
        { name: 'admin'; isMut: true; isSigner: true },
        { name: 'systemProgram'; isMut: false; isSigner: false },
      ]
      args: [{ name: 'provider'; type: { defined: 'RulesProvider' } }]
    },
    {
      name: 'setRules'
      docs: ["Replaces the rules' settings (admin only)."]
      accounts: [
        { name: 'rules'; isMut: true; isSigner: false },
        { name: 'admin'; isMut: false; isSigner: true },
      ]
      args: [{ name: 'settings'; type: { defined: 'RulesSettings' } }]
    },
    {
      name: 'tokenAddress'
      docs: [
        'a17 factory (`token_address`): returns `ext.uid_answer` as is. Statics: the rules account.',
      ]
      accounts: [{ name: 'rules'; isMut: false; isSigner: false }]
      args: [{ name: 'Query'; type: { defined: 'UidQuery' } }]
    },
  ]
  accounts: [
    {
      name: 'rules'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'bump'; type: 'u8' },
          { name: 'rulesId'; type: 'publicKey' },
          { name: 'admin'; type: 'publicKey' },
          { name: 'settings'; type: { defined: 'RulesSettings' } },
          {
            name: 'volume'
            docs: ['Total amount accepted while `volume_cap` is set.']
            type: 'u64'
          },
          {
            name: 'provider'
            docs: ['Appended after `volume`: earlier rules accounts decode with the default.']
            type: { defined: 'RulesProvider' }
          },
          {
            name: 'ext'
            docs: [
              'Increment 2i, appended after `provider`: earlier rules accounts decode with the default.',
            ]
            type: { defined: 'RulesExt' }
          },
        ]
      }
    },
  ]
  types: [
    {
      name: 'BlocklistAddress'
      type: {
        kind: 'enum'
        variants: [
          { name: 'Solana'; fields: ['publicKey'] },
          {
            name: 'Remote'
            fields: [
              { name: 'raw'; type: 'bytes' },
              { name: 'evm'; type: { option: { array: ['u8', 20] } } },
            ]
          },
        ]
      }
    },
    {
      name: 'BlocklistQuery'
      type: {
        kind: 'struct'
        fields: [
          { name: 'list'; type: 'publicKey' },
          { name: 'addresses'; type: { vec: { defined: 'BlocklistAddress' } } },
        ]
      }
    },
    {
      name: 'CheckTransferParams'
      docs: [
        'The engine interface. Every call passes, in order:',
        '0. the hook authority `[HOOK_AUTHORITY_SEED, group]` of the calling pool program, as a signer',
        '(the engine checks it against the pool program it trusts and `group`);',
        "1. the engine's static accounts, read-only except those `PolicyEngineConfig.writable_statics`",
        'marks, which the engine program must own (its state, e.g. a volume counter).',
        '',
        'What an engine must do itself (review 2e fixes R1, N3):',
        '- Account 0 proves which group a call is for, not consent to share state. Any group can name any',
        'engine and any of its accounts, so an engine must authorize groups at `attach` and on every',
        'call (its own allowlist of groups) and key every writable state by `params.group`, or one group',
        "can consume another's limits.",
        '- The read-only hook-authority signature can be forwarded by the engine to programs whose',
        'accounts it holds; nothing should trust account 0 for more than "the pool, for this group".',
        '- On receive, the party is the owner of the token account credited, not its delegate or close',
        'authority (a blocked party acting through another key is the Sybil case, as on EVM).',
        '',
        'Pool data (G12, EVM `IAdditionalPoolDataProvider`): an engine whose config sets',
        '`ENGINE_PROVIDES_POOL_DATA` (bit 7 of `writable_statics`; such an engine runs in both',
        'directions) provides the additional data of the long pool data format on send, as the return',
        'data of `check_transfer`: `set_return_data(&[ENGINE_POOL_DATA_MARKER, data..])`, the one-byte',
        'marker `0x01` then at most 512 bytes (the marker alone = empty data). The pool reads it right',
        'after the call and refuses return data another program set, return data without the marker, and',
        'no return data at all (`EnginePoolDataMissing`): it never sends empty data in their place.',
        "`set_return_data` must be the engine's last action that can touch return data: every CPI the",
        "engine makes after it resets the return data (to the callee's, or to none), and the pool then",
        'refuses the transfer. On receive the engine gets the',
        'whole source pool data in `data`, and validates it by failing: an engine that requires data must',
        "also refuse empty and legacy data (no additional data), as EVM's factory-UID provider does. Any",
        'engine may validate received pool data this way, provider or not.',
        '',
        "Call depth: a program send runs sender (1) → router (2) → pool (3) → engine (4), and Solana's",
        'maximum instruction stack height is 5, so an engine may make at most one CPI of its own there.',
        "The pool does not restrict it (it cannot), and needs none: the pool's own `emit_cpi!` runs at",
        'height 4 too. Re-entering the pool is impossible (the runtime refuses A → B → A).',
        '',
        'Scoped engines (a13): the signer is `[HOOK_AUTHORITY_SEED_V2, group, engine program, policy',
        'scope, chain]` (see [`scoped_hook_authority_address`]); `CheckTransferParams.policy` names the',
        'scope, and `attach`/`detach` the policy and chain of `EngineAttachParams`. Rules for an engine:',
        "- authorize by (group, policy scope), never by the attach-time signer: a default section's",
        "engine is attached with chain 0 and called with each transfer's chain;",
        '- latch: once it accepted a scoped `attach` for a group, refuse the unscoped signer',
        '`[HOOK_AUTHORITY_SEED, group]` for that group, with or without `policy`: an unscoped engine',
        'elsewhere in the group holds that signer and could forward it (B I-2, review M5);',
        '- a scope flip runs `attach` with the new signer, then `detach` with the old one.',
        '',
        'Trailing bytes (2i-c, review 37-A m-3): an engine must ignore instruction bytes after the',
        "fields it knows (Anchor's dispatcher does: it decodes with `deserialize`, not",
        '`try_from_slice`). The scoped tail grew in 2i-c (`amount_post_fee`) and may grow again; an',
        'engine with a strict decoder breaks on such a change.',
        '',
        'The transfer an engine is asked about (EVM ACE context).',
      ]
      type: {
        kind: 'struct'
        fields: [
          { name: 'group'; docs: ['The group whose hook authority signs.']; type: 'publicKey' },
          { name: 'direction'; docs: ['0 = send (outbound), 1 = receive (inbound).']; type: 'u8' },
          { name: 'mint'; type: 'publicKey' },
          { name: 'remoteChainSelector'; type: 'u64' },
          {
            name: 'localParty'
            docs: [
              'The sender on send; on receive, the owner of the token account credited (the wallet, also',
              'when the message names a token account as is: review 2e B1).',
            ]
            type: 'publicKey'
          },
          {
            name: 'remoteParty'
            docs: ['The receiver on send, the original sender on receive (raw bytes).']
            type: 'bytes'
          },
          {
            name: 'amount'
            docs: [
              'Local token units (the amount sent before the pool fee, or the amount released); the',
              'post-fee amount of a send is `amount_post_fee`.',
            ]
            type: 'u64'
          },
          { name: 'finality'; type: { defined: 'FinalityConfig' } },
          {
            name: 'data'
            docs: ['`token_args` on send; the source pool data on receive.']
            type: 'bytes'
          },
          {
            name: 'policy'
            docs: [
              "Increment 2i (a13): the policy scope of a scoped engine's call (`Pubkey::default()` = the",
              "group's own records; a named `Policy`; a lane's `ChainConfigV2` for its inline hook).",
              'Appended and sent only to scoped engines: absent on the wire = an unscoped (2h) call, which',
              'decodes as `None`.',
            ]
            type: { option: 'publicKey' }
          },
          {
            name: 'amountPostFee'
            docs: [
              'Increment 2i (2i-c G5, EVM `preflightCheck.amountPostFee`): on send, the amount burned',
              "after the pool's BPS fee; on receive, equal to `amount` (EVM `postflightCheck.localAmount`:",
              'no fee on receive). Appended after `policy` and sent only with it (scoped engines): an',
              'unscoped (2h) call carries neither, and decodes as `None`. A scoped call always carries it',
              '(`Some`; a scoped call without it is refused, `InvalidInputs`: every call site sets it), so',
              "its bytes are exactly this type's Borsh encoding.",
            ]
            type: { option: 'u64' }
          },
        ]
      }
    },
    {
      name: 'EngineAttachParams'
      docs: ['Which security section an engine is attached to or detached from.']
      type: {
        kind: 'struct'
        fields: [
          { name: 'group'; type: 'publicKey' },
          {
            name: 'policy'
            docs: ["`None`: the group's own security policy; `Some`: a named policy."]
            type: { option: 'publicKey' }
          },
          {
            name: 'remoteChainSelector'
            docs: ['`None`: the default section; `Some`: one chain record.']
            type: { option: 'u64' }
          },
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
      name: 'InitRulesParams'
      type: {
        kind: 'struct'
        fields: [
          { name: 'rulesId'; type: 'publicKey' },
          { name: 'settings'; type: { defined: 'RulesSettings' } },
        ]
      }
    },
    {
      name: 'RemoteTokenQuery'
      type: {
        kind: 'struct'
        fields: [
          { name: 'group'; type: 'publicKey' },
          {
            name: 'policy'
            docs: ["`None`: the group's own records; `Some`: a named policy (b1)."]
            type: { option: 'publicKey' }
          },
          { name: 'mint'; type: 'publicKey' },
          { name: 'remoteChainSelector'; type: 'u64' },
        ]
      }
    },
    {
      name: 'Rules'
      type: {
        kind: 'struct'
        fields: [
          { name: 'version'; type: 'u8' },
          { name: 'bump'; type: 'u8' },
          { name: 'rulesId'; type: 'publicKey' },
          { name: 'admin'; type: 'publicKey' },
          { name: 'settings'; type: { defined: 'RulesSettings' } },
          {
            name: 'volume'
            docs: ['Total amount accepted while `volume_cap` is set.']
            type: 'u64'
          },
          {
            name: 'provider'
            docs: ['Appended after `volume`: earlier rules accounts decode with the default.']
            type: { defined: 'RulesProvider' }
          },
          {
            name: 'ext'
            docs: [
              'Increment 2i, appended after `provider`: earlier rules accounts decode with the default.',
            ]
            type: { defined: 'RulesExt' }
          },
        ]
      }
    },
    {
      name: 'RulesExt'
      docs: ["Increment 2i settings (P-H): the a13 latch and the a11/a12/a17 interfaces' answers."]
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'scopedLatch'
            docs: [
              'a13: set by a scoped `attach` (rules writable) or the admin; the 2h signer is then refused.',
            ]
            type: 'bool'
          },
          {
            name: 'remoteTokenAnswer'
            docs: ["`get_remote_token`'s return data, as is."]
            type: { option: 'bytes' }
          },
          {
            name: 'uidAnswer'
            docs: ["`token_address`'s return data, as is."]
            type: { option: 'bytes' }
          },
          {
            name: 'blocked'
            docs: ['`is_blocked`: the addresses this list blocks (exact bytes).']
            type: { vec: 'bytes' }
          },
          {
            name: 'listAnswerOverride'
            docs: ['`is_blocked`: return this instead of the computed answer.']
            type: { option: 'bytes' }
          },
          {
            name: 'postFeeCap'
            docs: [
              '2i-c G5: largest `amount_post_fee` allowed when the call carries one (scoped calls); 0 = no',
              'cap. Appended last; in force only on rules of `RULES_VERSION_POST_FEE` (see',
              '`Rules::post_fee_cap`).',
            ]
            type: 'u64'
          },
        ]
      }
    },
    {
      name: 'RulesProvider'
      docs: [
        "A pool-data provider's settings (G12), stored after `Rules.volume`. A rules account written",
        'before them has none: it decodes as the default (no provider), from zero padding or from the',
        'end of its data.',
      ]
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'providePoolData'
            docs: [
              "Return data of `check_transfer` on send, after the marker (the provider's additional data).",
            ]
            type: { option: 'bytes' }
          },
          {
            name: 'requiredAdditional'
            docs: [
              'On receive, the additional data the source pool data must carry (long format, non-empty).',
            ]
            type: { option: 'bytes' }
          },
          {
            name: 'foreignReturnData'
            docs: [
              'On send, after setting its own return data, call the token program on the mint, which sets',
              'return data of its own.',
            ]
            type: 'bool'
          },
          {
            name: 'eraseReturnData'
            docs: [
              'On send, after setting its own return data, call `noop` on itself: no return data is left.',
            ]
            type: 'bool'
          },
          {
            name: 'omitMarker'
            docs: ['Return `provide_pool_data` without the marker.']
            type: 'bool'
          },
        ]
      }
    },
    {
      name: 'RulesSettings'
      type: {
        kind: 'struct'
        fields: [
          {
            name: 'denied'
            docs: ['Local parties (senders on send, receivers on receive) the engine denies.']
            type: { vec: 'publicKey' }
          },
          {
            name: 'amountCap'
            docs: ['Largest amount allowed (local units); 0 = no cap.']
            type: 'u64'
          },
          { name: 'refuseAttach'; type: 'bool' },
          { name: 'failDetach'; type: 'bool' },
          {
            name: 'poolProgram'
            docs: ['The pool program whose hook authority must sign.']
            type: 'publicKey'
          },
          {
            name: 'group'
            docs: ['The one group these rules (and their volume) serve: every call must be for it.']
            type: 'publicKey'
          },
          {
            name: 'volumeCap'
            docs: [
              'Largest total amount seen by `check_transfer` (local units); 0 = no cap, no state written.',
            ]
            type: 'u64'
          },
        ]
      }
    },
    {
      name: 'UidQuery'
      type: { kind: 'struct'; fields: [{ name: 'uid'; type: { array: ['u8', 32] } }] }
    },
  ]
  errors: [
    { code: 6000; name: 'Denied'; msg: 'The policy engine denies this transfer' },
    {
      code: 6001
      name: 'AmountCapExceeded'
      msg: "The transfer exceeds the policy engine's amount cap"
    },
    { code: 6002; name: 'AttachRefused'; msg: 'The policy engine refuses to be attached' },
    { code: 6003; name: 'DetachFailed'; msg: 'The policy engine failed to detach' },
    { code: 6004; name: 'TooManyDenied'; msg: 'Too many denied parties' },
    { code: 6005; name: 'Unauthorized'; msg: 'Only the rules admin' },
    { code: 6006; name: 'NotThePool'; msg: "Not signed by the trusted pool's hook authority" },
    { code: 6007; name: 'GroupNotAuthorized'; msg: 'These rules do not serve this group' },
    {
      code: 6008
      name: 'VolumeCapExceeded'
      msg: "The transfer exceeds the policy engine's volume cap"
    },
    {
      code: 6009
      name: 'StateNotWritable'
      msg: 'The rules account must be writable to keep the volume'
    },
    {
      code: 6010
      name: 'AdditionalDataRefused'
      msg: 'The source pool data does not carry the additional data these rules require'
    },
    { code: 6011; name: 'DataTooLong'; msg: 'Engine data longer than 600 bytes' },
    {
      code: 6012
      name: 'ForeignAccountsMissing'
      msg: 'foreign_return_data needs the token program and the mint as statics 2 and 3'
    },
    {
      code: 6013
      name: 'SelfAccountMissing'
      msg: 'erase_return_data needs the engine program among its statics'
    },
    {
      code: 6014
      name: 'ScopedSignerRequired'
      msg: 'A scoped attach latched these rules: the unscoped hook authority is refused'
    },
    {
      code: 6015
      name: 'PostFeeCapExceeded'
      msg: "The transfer's post-fee amount exceeds the policy engine's post-fee cap"
    },
  ]
}

export const IDL: TestPolicyEngine = {
  version: '2.1.0',
  name: 'test_policy_engine',
  instructions: [
    {
      name: 'attach',
      accounts: [
        { name: 'poolAuthority', isMut: false, isSigner: true },
        { name: 'rules', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'EngineAttachParams' } }],
    },
    {
      name: 'checkTransfer',
      docs: [
        'Denies (reverts) a transfer by its local party, its amount or the volume seen; as a',
        'provider, returns pool data on send and validates it on receive.',
      ],
      accounts: [
        { name: 'poolAuthority', isMut: false, isSigner: true },
        { name: 'rules', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'CheckTransferParams' } }],
    },
    {
      name: 'detach',
      accounts: [
        { name: 'poolAuthority', isMut: false, isSigner: true },
        { name: 'rules', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'EngineAttachParams' } }],
    },
    {
      name: 'getRemoteToken',
      docs: [
        'a11 provider (`get_remote_token`): returns `ext.remote_token_answer` as is (none: no',
        'return data). Statics: the rules account.',
      ],
      accounts: [{ name: 'rules', isMut: false, isSigner: false }],
      args: [{ name: 'Query', type: { defined: 'RemoteTokenQuery' } }],
    },
    {
      name: 'initRules',
      docs: ['Creates a rules account; the signer becomes its admin.'],
      accounts: [
        { name: 'rules', isMut: true, isSigner: false },
        { name: 'admin', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
      ],
      args: [{ name: 'params', type: { defined: 'InitRulesParams' } }],
    },
    {
      name: 'isBlocked',
      docs: [
        'a12 external list (`is_blocked`): the rules account is the list. An address is blocked',
        "when `ext.blocked` holds its bytes (a Solana key, or a remote party's raw bytes or EVM",
        'form). Answers `[0x01, count, bitmap]`; `ext.list_answer_override` replaces the answer.',
      ],
      accounts: [{ name: 'rules', isMut: false, isSigner: false }],
      args: [{ name: 'query', type: { defined: 'BlocklistQuery' } }],
    },
    {
      name: 'noop',
      docs: ['Does nothing (the `erase_return_data` call: it sets no return data).'],
      accounts: [],
      args: [],
    },
    {
      name: 'reassign',
      docs: [
        'Hands the rules account to `new_owner` (admin only; tests of a list whose owner changed,',
        'review 30-A MA-3): its data is zeroed first, as the runtime requires.',
      ],
      accounts: [
        { name: 'rules', isMut: true, isSigner: false },
        { name: 'admin', isMut: false, isSigner: true },
      ],
      args: [{ name: 'newOwner', type: 'publicKey' }],
    },
    {
      name: 'setExt',
      docs: [
        "Replaces the rules' increment-2i settings (admin only; the scoped latch is kept unless",
        '`ext.scoped_latch` sets it); grows a rules account written before them.',
      ],
      accounts: [
        { name: 'rules', isMut: true, isSigner: false },
        { name: 'admin', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
      ],
      args: [{ name: 'ext', type: { defined: 'RulesExt' } }],
    },
    {
      name: 'setProvider',
      docs: [
        "Replaces the rules' pool-data provider settings (admin only); grows a rules account written",
        'before them.',
      ],
      accounts: [
        { name: 'rules', isMut: true, isSigner: false },
        { name: 'admin', isMut: true, isSigner: true },
        { name: 'systemProgram', isMut: false, isSigner: false },
      ],
      args: [{ name: 'provider', type: { defined: 'RulesProvider' } }],
    },
    {
      name: 'setRules',
      docs: ["Replaces the rules' settings (admin only)."],
      accounts: [
        { name: 'rules', isMut: true, isSigner: false },
        { name: 'admin', isMut: false, isSigner: true },
      ],
      args: [{ name: 'settings', type: { defined: 'RulesSettings' } }],
    },
    {
      name: 'tokenAddress',
      docs: [
        'a17 factory (`token_address`): returns `ext.uid_answer` as is. Statics: the rules account.',
      ],
      accounts: [{ name: 'rules', isMut: false, isSigner: false }],
      args: [{ name: 'Query', type: { defined: 'UidQuery' } }],
    },
  ],
  accounts: [
    {
      name: 'rules',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'bump', type: 'u8' },
          { name: 'rulesId', type: 'publicKey' },
          { name: 'admin', type: 'publicKey' },
          { name: 'settings', type: { defined: 'RulesSettings' } },
          {
            name: 'volume',
            docs: ['Total amount accepted while `volume_cap` is set.'],
            type: 'u64',
          },
          {
            name: 'provider',
            docs: ['Appended after `volume`: earlier rules accounts decode with the default.'],
            type: { defined: 'RulesProvider' },
          },
          {
            name: 'ext',
            docs: [
              'Increment 2i, appended after `provider`: earlier rules accounts decode with the default.',
            ],
            type: { defined: 'RulesExt' },
          },
        ],
      },
    },
  ],
  types: [
    {
      name: 'BlocklistAddress',
      type: {
        kind: 'enum',
        variants: [
          { name: 'Solana', fields: ['publicKey'] },
          {
            name: 'Remote',
            fields: [
              { name: 'raw', type: 'bytes' },
              { name: 'evm', type: { option: { array: ['u8', 20] } } },
            ],
          },
        ],
      },
    },
    {
      name: 'BlocklistQuery',
      type: {
        kind: 'struct',
        fields: [
          { name: 'list', type: 'publicKey' },
          { name: 'addresses', type: { vec: { defined: 'BlocklistAddress' } } },
        ],
      },
    },
    {
      name: 'CheckTransferParams',
      docs: [
        'The engine interface. Every call passes, in order:',
        '0. the hook authority `[HOOK_AUTHORITY_SEED, group]` of the calling pool program, as a signer',
        '(the engine checks it against the pool program it trusts and `group`);',
        "1. the engine's static accounts, read-only except those `PolicyEngineConfig.writable_statics`",
        'marks, which the engine program must own (its state, e.g. a volume counter).',
        '',
        'What an engine must do itself (review 2e fixes R1, N3):',
        '- Account 0 proves which group a call is for, not consent to share state. Any group can name any',
        'engine and any of its accounts, so an engine must authorize groups at `attach` and on every',
        'call (its own allowlist of groups) and key every writable state by `params.group`, or one group',
        "can consume another's limits.",
        '- The read-only hook-authority signature can be forwarded by the engine to programs whose',
        'accounts it holds; nothing should trust account 0 for more than "the pool, for this group".',
        '- On receive, the party is the owner of the token account credited, not its delegate or close',
        'authority (a blocked party acting through another key is the Sybil case, as on EVM).',
        '',
        'Pool data (G12, EVM `IAdditionalPoolDataProvider`): an engine whose config sets',
        '`ENGINE_PROVIDES_POOL_DATA` (bit 7 of `writable_statics`; such an engine runs in both',
        'directions) provides the additional data of the long pool data format on send, as the return',
        'data of `check_transfer`: `set_return_data(&[ENGINE_POOL_DATA_MARKER, data..])`, the one-byte',
        'marker `0x01` then at most 512 bytes (the marker alone = empty data). The pool reads it right',
        'after the call and refuses return data another program set, return data without the marker, and',
        'no return data at all (`EnginePoolDataMissing`): it never sends empty data in their place.',
        "`set_return_data` must be the engine's last action that can touch return data: every CPI the",
        "engine makes after it resets the return data (to the callee's, or to none), and the pool then",
        'refuses the transfer. On receive the engine gets the',
        'whole source pool data in `data`, and validates it by failing: an engine that requires data must',
        "also refuse empty and legacy data (no additional data), as EVM's factory-UID provider does. Any",
        'engine may validate received pool data this way, provider or not.',
        '',
        "Call depth: a program send runs sender (1) → router (2) → pool (3) → engine (4), and Solana's",
        'maximum instruction stack height is 5, so an engine may make at most one CPI of its own there.',
        "The pool does not restrict it (it cannot), and needs none: the pool's own `emit_cpi!` runs at",
        'height 4 too. Re-entering the pool is impossible (the runtime refuses A → B → A).',
        '',
        'Scoped engines (a13): the signer is `[HOOK_AUTHORITY_SEED_V2, group, engine program, policy',
        'scope, chain]` (see [`scoped_hook_authority_address`]); `CheckTransferParams.policy` names the',
        'scope, and `attach`/`detach` the policy and chain of `EngineAttachParams`. Rules for an engine:',
        "- authorize by (group, policy scope), never by the attach-time signer: a default section's",
        "engine is attached with chain 0 and called with each transfer's chain;",
        '- latch: once it accepted a scoped `attach` for a group, refuse the unscoped signer',
        '`[HOOK_AUTHORITY_SEED, group]` for that group, with or without `policy`: an unscoped engine',
        'elsewhere in the group holds that signer and could forward it (B I-2, review M5);',
        '- a scope flip runs `attach` with the new signer, then `detach` with the old one.',
        '',
        'Trailing bytes (2i-c, review 37-A m-3): an engine must ignore instruction bytes after the',
        "fields it knows (Anchor's dispatcher does: it decodes with `deserialize`, not",
        '`try_from_slice`). The scoped tail grew in 2i-c (`amount_post_fee`) and may grow again; an',
        'engine with a strict decoder breaks on such a change.',
        '',
        'The transfer an engine is asked about (EVM ACE context).',
      ],
      type: {
        kind: 'struct',
        fields: [
          { name: 'group', docs: ['The group whose hook authority signs.'], type: 'publicKey' },
          { name: 'direction', docs: ['0 = send (outbound), 1 = receive (inbound).'], type: 'u8' },
          { name: 'mint', type: 'publicKey' },
          { name: 'remoteChainSelector', type: 'u64' },
          {
            name: 'localParty',
            docs: [
              'The sender on send; on receive, the owner of the token account credited (the wallet, also',
              'when the message names a token account as is: review 2e B1).',
            ],
            type: 'publicKey',
          },
          {
            name: 'remoteParty',
            docs: ['The receiver on send, the original sender on receive (raw bytes).'],
            type: 'bytes',
          },
          {
            name: 'amount',
            docs: [
              'Local token units (the amount sent before the pool fee, or the amount released); the',
              'post-fee amount of a send is `amount_post_fee`.',
            ],
            type: 'u64',
          },
          { name: 'finality', type: { defined: 'FinalityConfig' } },
          {
            name: 'data',
            docs: ['`token_args` on send; the source pool data on receive.'],
            type: 'bytes',
          },
          {
            name: 'policy',
            docs: [
              "Increment 2i (a13): the policy scope of a scoped engine's call (`Pubkey::default()` = the",
              "group's own records; a named `Policy`; a lane's `ChainConfigV2` for its inline hook).",
              'Appended and sent only to scoped engines: absent on the wire = an unscoped (2h) call, which',
              'decodes as `None`.',
            ],
            type: { option: 'publicKey' },
          },
          {
            name: 'amountPostFee',
            docs: [
              'Increment 2i (2i-c G5, EVM `preflightCheck.amountPostFee`): on send, the amount burned',
              "after the pool's BPS fee; on receive, equal to `amount` (EVM `postflightCheck.localAmount`:",
              'no fee on receive). Appended after `policy` and sent only with it (scoped engines): an',
              'unscoped (2h) call carries neither, and decodes as `None`. A scoped call always carries it',
              '(`Some`; a scoped call without it is refused, `InvalidInputs`: every call site sets it), so',
              "its bytes are exactly this type's Borsh encoding.",
            ],
            type: { option: 'u64' },
          },
        ],
      },
    },
    {
      name: 'EngineAttachParams',
      docs: ['Which security section an engine is attached to or detached from.'],
      type: {
        kind: 'struct',
        fields: [
          { name: 'group', type: 'publicKey' },
          {
            name: 'policy',
            docs: ["`None`: the group's own security policy; `Some`: a named policy."],
            type: { option: 'publicKey' },
          },
          {
            name: 'remoteChainSelector',
            docs: ['`None`: the default section; `Some`: one chain record.'],
            type: { option: 'u64' },
          },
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
      name: 'InitRulesParams',
      type: {
        kind: 'struct',
        fields: [
          { name: 'rulesId', type: 'publicKey' },
          { name: 'settings', type: { defined: 'RulesSettings' } },
        ],
      },
    },
    {
      name: 'RemoteTokenQuery',
      type: {
        kind: 'struct',
        fields: [
          { name: 'group', type: 'publicKey' },
          {
            name: 'policy',
            docs: ["`None`: the group's own records; `Some`: a named policy (b1)."],
            type: { option: 'publicKey' },
          },
          { name: 'mint', type: 'publicKey' },
          { name: 'remoteChainSelector', type: 'u64' },
        ],
      },
    },
    {
      name: 'Rules',
      type: {
        kind: 'struct',
        fields: [
          { name: 'version', type: 'u8' },
          { name: 'bump', type: 'u8' },
          { name: 'rulesId', type: 'publicKey' },
          { name: 'admin', type: 'publicKey' },
          { name: 'settings', type: { defined: 'RulesSettings' } },
          {
            name: 'volume',
            docs: ['Total amount accepted while `volume_cap` is set.'],
            type: 'u64',
          },
          {
            name: 'provider',
            docs: ['Appended after `volume`: earlier rules accounts decode with the default.'],
            type: { defined: 'RulesProvider' },
          },
          {
            name: 'ext',
            docs: [
              'Increment 2i, appended after `provider`: earlier rules accounts decode with the default.',
            ],
            type: { defined: 'RulesExt' },
          },
        ],
      },
    },
    {
      name: 'RulesExt',
      docs: ["Increment 2i settings (P-H): the a13 latch and the a11/a12/a17 interfaces' answers."],
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'scopedLatch',
            docs: [
              'a13: set by a scoped `attach` (rules writable) or the admin; the 2h signer is then refused.',
            ],
            type: 'bool',
          },
          {
            name: 'remoteTokenAnswer',
            docs: ["`get_remote_token`'s return data, as is."],
            type: { option: 'bytes' },
          },
          {
            name: 'uidAnswer',
            docs: ["`token_address`'s return data, as is."],
            type: { option: 'bytes' },
          },
          {
            name: 'blocked',
            docs: ['`is_blocked`: the addresses this list blocks (exact bytes).'],
            type: { vec: 'bytes' },
          },
          {
            name: 'listAnswerOverride',
            docs: ['`is_blocked`: return this instead of the computed answer.'],
            type: { option: 'bytes' },
          },
          {
            name: 'postFeeCap',
            docs: [
              '2i-c G5: largest `amount_post_fee` allowed when the call carries one (scoped calls); 0 = no',
              'cap. Appended last; in force only on rules of `RULES_VERSION_POST_FEE` (see',
              '`Rules::post_fee_cap`).',
            ],
            type: 'u64',
          },
        ],
      },
    },
    {
      name: 'RulesProvider',
      docs: [
        "A pool-data provider's settings (G12), stored after `Rules.volume`. A rules account written",
        'before them has none: it decodes as the default (no provider), from zero padding or from the',
        'end of its data.',
      ],
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'providePoolData',
            docs: [
              "Return data of `check_transfer` on send, after the marker (the provider's additional data).",
            ],
            type: { option: 'bytes' },
          },
          {
            name: 'requiredAdditional',
            docs: [
              'On receive, the additional data the source pool data must carry (long format, non-empty).',
            ],
            type: { option: 'bytes' },
          },
          {
            name: 'foreignReturnData',
            docs: [
              'On send, after setting its own return data, call the token program on the mint, which sets',
              'return data of its own.',
            ],
            type: 'bool',
          },
          {
            name: 'eraseReturnData',
            docs: [
              'On send, after setting its own return data, call `noop` on itself: no return data is left.',
            ],
            type: 'bool',
          },
          {
            name: 'omitMarker',
            docs: ['Return `provide_pool_data` without the marker.'],
            type: 'bool',
          },
        ],
      },
    },
    {
      name: 'RulesSettings',
      type: {
        kind: 'struct',
        fields: [
          {
            name: 'denied',
            docs: ['Local parties (senders on send, receivers on receive) the engine denies.'],
            type: { vec: 'publicKey' },
          },
          {
            name: 'amountCap',
            docs: ['Largest amount allowed (local units); 0 = no cap.'],
            type: 'u64',
          },
          { name: 'refuseAttach', type: 'bool' },
          { name: 'failDetach', type: 'bool' },
          {
            name: 'poolProgram',
            docs: ['The pool program whose hook authority must sign.'],
            type: 'publicKey',
          },
          {
            name: 'group',
            docs: [
              'The one group these rules (and their volume) serve: every call must be for it.',
            ],
            type: 'publicKey',
          },
          {
            name: 'volumeCap',
            docs: [
              'Largest total amount seen by `check_transfer` (local units); 0 = no cap, no state written.',
            ],
            type: 'u64',
          },
        ],
      },
    },
    {
      name: 'UidQuery',
      type: { kind: 'struct', fields: [{ name: 'uid', type: { array: ['u8', 32] } }] },
    },
  ],
  errors: [
    { code: 6000, name: 'Denied', msg: 'The policy engine denies this transfer' },
    {
      code: 6001,
      name: 'AmountCapExceeded',
      msg: "The transfer exceeds the policy engine's amount cap",
    },
    { code: 6002, name: 'AttachRefused', msg: 'The policy engine refuses to be attached' },
    { code: 6003, name: 'DetachFailed', msg: 'The policy engine failed to detach' },
    { code: 6004, name: 'TooManyDenied', msg: 'Too many denied parties' },
    { code: 6005, name: 'Unauthorized', msg: 'Only the rules admin' },
    { code: 6006, name: 'NotThePool', msg: "Not signed by the trusted pool's hook authority" },
    { code: 6007, name: 'GroupNotAuthorized', msg: 'These rules do not serve this group' },
    {
      code: 6008,
      name: 'VolumeCapExceeded',
      msg: "The transfer exceeds the policy engine's volume cap",
    },
    {
      code: 6009,
      name: 'StateNotWritable',
      msg: 'The rules account must be writable to keep the volume',
    },
    {
      code: 6010,
      name: 'AdditionalDataRefused',
      msg: 'The source pool data does not carry the additional data these rules require',
    },
    { code: 6011, name: 'DataTooLong', msg: 'Engine data longer than 600 bytes' },
    {
      code: 6012,
      name: 'ForeignAccountsMissing',
      msg: 'foreign_return_data needs the token program and the mint as statics 2 and 3',
    },
    {
      code: 6013,
      name: 'SelfAccountMissing',
      msg: 'erase_return_data needs the engine program among its statics',
    },
    {
      code: 6014,
      name: 'ScopedSignerRequired',
      msg: 'A scoped attach latched these rules: the unscoped hook authority is refused',
    },
    {
      code: 6015,
      name: 'PostFeeCapExceeded',
      msg: "The transfer's post-fee amount exceeds the policy engine's post-fee cap",
    },
  ],
}
