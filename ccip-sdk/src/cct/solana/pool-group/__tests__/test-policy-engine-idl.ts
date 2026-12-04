/**
 * TEST-ONLY. Anchor 0.29 IDL of `test_policy_engine` (the reference and mock policy engine of the
 * pool-groups program: deny list, amount and volume caps, and the pool-data provider with the `0x01`
 * marker, erase, omit-marker and foreign-return-data modes), for the provider fork tests (design S9
 * §5.2 step 8).
 *
 * From the pool-groups fork of smartcontractkit/chainlink-ccip-solana@7b2843b (branch solana-groups-2h),
 * contracts/target/idl/test_policy_engine.json, with the S8a converter (every instruction and account
 * discriminator checked); regenerate rather than edit. The Devnet engine is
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
      name: 'noop'
      docs: ['Does nothing (the `erase_return_data` call: it sets no return data).']
      accounts: []
      args: []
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
        ]
      }
    },
  ]
  types: [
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
              'Local token units (the amount sent before the pool fee, or the amount released).',
            ]
            type: 'u64'
          },
          { name: 'finality'; type: { defined: 'FinalityConfig' } },
          {
            name: 'data'
            docs: ['`token_args` on send; the source pool data on receive.']
            type: 'bytes'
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
      name: 'noop',
      docs: ['Does nothing (the `erase_return_data` call: it sets no return data).'],
      accounts: [],
      args: [],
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
        ],
      },
    },
  ],
  types: [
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
              'Local token units (the amount sent before the pool fee, or the amount released).',
            ],
            type: 'u64',
          },
          { name: 'finality', type: { defined: 'FinalityConfig' } },
          {
            name: 'data',
            docs: ['`token_args` on send; the source pool data on receive.'],
            type: 'bytes',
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
  ],
}
