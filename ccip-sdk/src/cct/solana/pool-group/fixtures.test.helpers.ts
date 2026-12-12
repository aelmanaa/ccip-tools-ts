/**
 * Account fixtures of a pool-groups lane toward Sepolia, shared by the pool-group unit tests.
 *
 * @packageDocumentation
 */

import { BN, BorshAccountsCoder } from '@coral-xyz/anchor'
import {
  type Connection,
  type VersionedTransaction,
  AddressLookupTableProgram,
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
} from '@solana/web3.js'

import { networkInfo } from '../../../networks.ts'
import { sighash } from '../../../solana/coder.ts'
import { SolanaChain } from '../../../solana/index.ts'
import { deriveTokenPoolChainConfigV2Pda } from '../../../solana/token-pool.ts'
import { deriveTokenAdminRegistryPda } from '../programs/router.ts'
import {
  deriveTokenPoolChainConfigPda,
  deriveTokenPoolConfigPda,
  deriveTokenPoolProgramDataPda,
} from '../programs/token-pool.ts'
import { GROUP_CHAIN_POLICY_FIXED_LEN, poolGroupPdas, poolGroupsCoder } from './accounts.ts'
import type { IdlPolicySections } from './lane.ts'

export const SEPOLIA = networkInfo('ethereum-testnet-sepolia').chainSelector
export const PROGRAM = Keypair.generate().publicKey
export const OTHER_PROGRAM = Keypair.generate().publicKey
export const ROUTER = Keypair.generate().publicKey
export const LUT = Keypair.generate().publicKey
export const MINT = Keypair.generate().publicKey
export const STATE = deriveTokenPoolConfigPda(PROGRAM, MINT)
export const GROUP = Keypair.generate().publicKey
export const POLICY = Keypair.generate().publicKey
export const CCV = Keypair.generate().publicKey
export const EVM_TOKEN = '0x1111111111111111111111111111111111111111'
export const EVM_POOL = '0x2222222222222222222222222222222222222222'
export const POLICY_POOL = '0x3333333333333333333333333333333333333333'
export const NOW = 1_800_000_000n
export const LUT_PROGRAM = AddressLookupTableProgram.programId
export const OFFRAMP = Keypair.generate().publicKey
export const SOURCE_CHAIN = PublicKey.findProgramAddressSync(
  [Buffer.from('source_chain_state'), Buffer.from(new BigUint64Array([SEPOLIA]).buffer)],
  OFFRAMP,
)[0]

export const hex = (h: string) => Buffer.from(h.slice(2), 'hex')
export const pad32 = (h: string) => Buffer.concat([Buffer.alloc(12), hex(h)])
export const disc = (name: string) => BorshAccountsCoder.accountDiscriminator(name)
export const bn = (v: bigint | number) => new BN(v.toString())

/** An IDL type's zero value, patched, then encoded (zero bytes are a valid Borsh default). */
export function encodeType(name: string, patch: (v: Record<string, unknown>) => void): Buffer {
  const value = poolGroupsCoder.types.decode<Record<string, unknown>>(name, Buffer.alloc(4096))
  patch(value)
  return poolGroupsCoder.types.encode(name, value)
}
export const account = (name: string, body: Buffer) => Buffer.concat([disc(name), body])

export function stateData(mint = MINT, router = ROUTER, decimals = 9): Buffer {
  return account(
    'State',
    encodeType('State', (v) => {
      v.version = 1
      Object.assign(v.config as object, { mint, decimals, router })
    }),
  )
}

export function registryData(
  interfaceVersion: number,
  lookupTable: PublicKey | null = LUT,
  size = 173,
): Buffer {
  const data = Buffer.alloc(size)
  disc('TokenAdminRegistry').copy(data, 0)
  data[8] = 1
  ;(lookupTable ?? PublicKey.default).toBuffer().copy(data, 73)
  MINT.toBuffer().copy(data, 137)
  if (size >= 172) {
    data[169] = 1 // resolution enabled
    data[171] = interfaceVersion
  }
  return data
}

/** An address lookup table account (`LookupTableMeta` is 56 bytes). */
export function lutData(addresses: PublicKey[], deactivated = false): Buffer {
  const meta = Buffer.alloc(56)
  meta.writeUInt32LE(1, 0)
  meta.writeBigUInt64LE(deactivated ? 5n : 0xffff_ffff_ffff_ffffn, 4)
  return Buffer.concat([meta, ...addresses.map((a) => a.toBuffer())])
}

/** A 2.x OffRamp `SourceChain`: one on-ramp, one default CCV, then `legacy_address_length`. */
export function sourceChainData(legacyAddressLength?: number): Buffer {
  const vec = (n: number) => {
    const b = Buffer.alloc(4)
    b.writeUInt32LE(n)
    return b
  }
  return Buffer.concat([
    Buffer.alloc(8 + 1 + 1 + 8 + 1),
    vec(1),
    Buffer.alloc(68),
    vec(1),
    Buffer.alloc(32),
    vec(0),
    legacyAddressLength === undefined ? Buffer.alloc(0) : Buffer.from([legacyAddressLength]),
  ])
}

export function clockData(now = NOW): Buffer {
  const data = Buffer.alloc(40)
  data.writeBigInt64LE(now, 32)
  return data
}

/** A `ChainConfig` at the program's standard length, with an optional marker after it. */
export function chainConfigData(
  marker?: Buffer,
  pools: Buffer[] = [hex(EVM_POOL)],
  token: Buffer = pad32(EVM_TOKEN),
  bucket: { tokens: number; lastUpdated: number } = {
    tokens: 500,
    lastUpdated: Math.floor(Date.now() / 1000),
  },
  /** The stored outbound config (default: disabled). */
  outboundCfg?: { enabled: boolean; capacity: number; rate: number },
): Buffer {
  const body = encodeType('ChainConfig', (v) => {
    const base = v.base as {
      remote: Record<string, unknown>
      outboundRateLimit: Record<string, unknown>
    }
    // a stored bucket of 500 tokens, under a disabled stored config
    base.outboundRateLimit.tokens = bn(bucket.tokens)
    base.outboundRateLimit.lastUpdated = bn(bucket.lastUpdated)
    if (outboundCfg)
      base.outboundRateLimit.cfg = {
        enabled: outboundCfg.enabled,
        capacity: bn(outboundCfg.capacity),
        rate: bn(outboundCfg.rate),
      }
    base.remote.poolAddresses = pools.map((address) => ({ address }))
    base.remote.tokenAddress = { address: token }
    base.remote.decimals = 18
  })
  const standardLen = 8 + 139 + pools.reduce((n, p) => n + 4 + p.length, 0)
  const data = Buffer.alloc(standardLen + (marker ? 8 : 0))
  account('ChainConfig', body).copy(data, 0)
  marker?.copy(data, standardLen)
  return data
}

export type Tail = {
  group?: PublicKey
  /** The lane's own `ccv_config` outbound list. */
  outboundCcvs?: PublicKey[]
  sources?: [number, number, number, number]
  slots?: PublicKey[]
  pausedOutbound?: boolean
  format?: 0 | 1
  driven?: boolean
  memberIndex?: number
  /** Group 3's `member_counted` (a hand-linked lane counted in its mint's membership). */
  counted?: boolean
  uid?: Buffer
  /** A pending CCV set the lane copied. */
  ccvPending?: { outbound: PublicKey[]; inbound: PublicKey[]; epoch: bigint; activatesAt: bigint }
  /** The body's threshold CCVs (`CCVConfig.threshold_*`). */
  thresholds?: { amount: bigint; outbound: PublicKey[]; inbound?: PublicKey[] }
  /** A 2h revision-1 tail: RemotePool and DestOverhead bytes, the trust byte, own-pool legacy bits. */
  rev1?: { remotePool: number; destOverhead: number; trust?: number; ownPoolLegacy?: number }
}

/** A Borsh `Vec<Pubkey>`. */
const keyVec = (keys: PublicKey[]) => {
  const len = Buffer.alloc(4)
  len.writeUInt32LE(keys.length)
  return Buffer.concat([len, ...keys.map((k) => k.toBuffer())])
}

export function chainConfigV2Data(tail?: Tail, mint = MINT): Buffer {
  const body = encodeType('ChainConfigV2', (v) => {
    Object.assign(v, { version: tail ? 2 : 1, mint, remoteChainSelector: bn(SEPOLIA) })
    if (tail?.outboundCcvs)
      Object.assign(v.ccvConfig as Record<string, unknown>, { outboundCcvs: tail.outboundCcvs })
    if (tail?.thresholds)
      Object.assign(v.ccvConfig as Record<string, unknown>, {
        thresholdAmount: bn(tail.thresholds.amount),
        thresholdOutboundCcvs: tail.thresholds.outbound,
        thresholdInboundCcvs: tail.thresholds.inbound ?? [],
      })
  })
  const data = account('ChainConfigV2', body)
  if (!tail) return data
  const ext = Buffer.alloc(32 + 4 + 128 + 1 + 1 + 1 + 8 + 1 + 4 + 27)
  ;(tail.group ?? PublicKey.default).toBuffer().copy(ext, 0)
  Buffer.from(tail.sources ?? [0, 0, 0, 0]).copy(ext, 32)
  ;(tail.slots ?? []).forEach((s, i) => s.toBuffer().copy(ext, 36 + 32 * i))
  ext[164] = tail.pausedOutbound ? 1 : 0
  ext[166] = tail.format ?? 0
  ext[175] = tail.driven ? 1 : 0
  ext.writeUInt32LE(tail.memberIndex ?? 0, 176)
  ext[197] = tail.counted ? 1 : 0
  if (tail.rev1) {
    ext[180] = 1
    ext[181] = tail.rev1.remotePool
    ext[182] = tail.rev1.destOverhead
    ext[183] = tail.rev1.trust ?? 0
    ext.writeUInt32LE(tail.rev1.ownPoolLegacy ?? 0, 184)
  }
  const uid = tail.uid ? Buffer.concat([Buffer.from([1]), tail.uid]) : Buffer.from([0])
  const p = tail.ccvPending
  const pending = p
    ? (() => {
        const tail8 = Buffer.alloc(16)
        tail8.writeBigUInt64LE(p.epoch, 0)
        tail8.writeBigInt64LE(p.activatesAt, 8)
        return Buffer.concat([Buffer.from([1]), keyVec(p.outbound), keyVec(p.inbound), tail8])
      })()
    : Buffer.from([0])
  // revision 1: the trailer (`inline_hook: None`) follows
  return Buffer.concat([data, ext, uid, pending, ...(tail.rev1 ? [Buffer.from([0])] : [])])
}

export type GroupChainOpts = {
  /** Both direction flags (`set_group_chain_pause`) set. */
  chainPaused?: boolean
  /** The record's fee is enabled with 192 bytes: it covers long pool data. */
  longFee?: boolean
  /** The RATE_LIMIT decimals binding (default 9, the fixture mint's); `null`: unbound. */
  rateLimitDecimals?: number | null
  /** The group's parity cutover, as the record mirrors it. */
  parityCutover?: boolean
  /** The record's outbound RATE_LIMIT config disabled. */
  outboundDisabled?: boolean
  /** The record's inbound RATE_LIMIT config (default: disabled). */
  inbound?: { capacity: number; rate: number }
  format?: 0 | 1
  laneMode?: 'off' | 'allMembers' | 'subset'
  drivenLanesPaused?: boolean
  groupPaused?: boolean
  bitmap?: number[]
  policyPoolLegacy?: boolean
  ccvs?: PublicKey[]
  /** SECURITY's inbound CCVs in force (2i-e fixtures). */
  inboundCcvs?: PublicKey[]
  /** SECURITY's CCVs pending from `activatesAt` (2i-e fixtures). */
  pendingCcvs?: { outbound: PublicKey[]; inbound?: PublicKey[]; activatesAt: bigint }
  securityGeneration?: number
  group?: PublicKey
  selector?: bigint
  /** The record's account version; defaults to 2 (2h, migrated). */
  recordVersion?: number
  /** `inherits_default` (a `PolicyType` bit mask on version 2); defaults to 0. */
  inherits?: number
  /** The cap the record mirrors (`max_bps_fee`, set). */
  maxBpsFee?: number
  /** 2i b2: the record is fenced by its group's `GroupSync`. */
  fenced?: boolean
  /** 2i b2: the epoch it was last stamped with (fenced records). */
  syncedEpoch?: number
  /** The record's FEE BPS (finality tier). */
  feeBps?: number
  /** The record's CONNECTION remote pools; defaults to `[POLICY_POOL]`. */
  remotePools?: string[]
  /** The record's RATE_LIMIT outbound capacity; defaults to 100. */
  outboundCapacity?: number
  /** The record's RATE_LIMIT outbound rate; defaults to 1 (0 with capacity 0 is a stop). */
  outboundRate?: number
  /** The record's fast-finality outbound bucket; defaults to disabled. */
  ftfOutbound?: { capacity: number; rate: number }
  /** The record's fast-finality inbound bucket; defaults to disabled. */
  ftfInbound?: { capacity: number; rate: number }
  /** A pending CCV set of the record's SECURITY. */
  pending?: { outbound: PublicKey[]; inbound: PublicKey[]; epoch: bigint; activatesAt: bigint }
  /** The record's SECURITY hooks. */
  hook?: {
    allowlist?: PublicKey
    blocklist?: PublicKey
    engine?: { program: PublicKey; statics: PublicKey[]; onSend: boolean; onReceive: boolean }
    /** `SecurityPolicy.hook_flags` (2i P-H; bit 0: the blocklist is an external list's commitment). */
    flags?: number
  }
  /** CONNECTION's allowed finality (default: full finality only). */
  allowedFinality?: { flags: number; blockDepth: number }
}

export function groupChainData(opts: GroupChainOpts = {}): Buffer {
  const body = encodeType('GroupChainPolicy', (v) => {
    v.version = opts.recordVersion ?? 2
    v.inheritsDefault = opts.inherits ?? 0
    v.group = opts.group ?? GROUP
    v.remoteChainSelector = bn(opts.selector ?? SEPOLIA)
    v.groupPaused = !!opts.groupPaused
    v.drivenLanesPaused = !!opts.drivenLanesPaused
    v.securityGeneration = opts.securityGeneration ?? 0
    v.laneMode = { [opts.laneMode ?? 'off']: {} }
    // a 2h record is bound to the fixture mint's 9 decimals unless the test says otherwise
    const binding = opts.rateLimitDecimals === undefined ? 9 : opts.rateLimitDecimals
    Object.assign(v, {
      rateLimitDecimals: binding ?? 0,
      rateLimitDecimalsSet: binding !== null,
      parityCutover: !!opts.parityCutover,
    })
    if (opts.maxBpsFee !== undefined)
      Object.assign(v, { maxBpsFee: opts.maxBpsFee, maxBpsFeeSet: true })
    // 2i b2: a fenced record and the epoch it was last stamped with
    if (opts.fenced) Object.assign(v, { fenced: true, syncedEpoch: opts.syncedEpoch ?? 0 })
    if (opts.chainPaused) Object.assign(v, { pausedOutbound: true, pausedInbound: true })
    if (opts.longFee)
      Object.assign(
        (v.policy as { fee: { tokenTransferFeeConfig: Record<string, unknown> } }).fee
          .tokenTransferFeeConfig,
        { destGasOverhead: 90_000, destBytesOverhead: 192, isEnabled: true },
      )
    if (opts.feeBps !== undefined)
      Object.assign(
        (v.policy as { fee: { tokenTransferFeeConfig: Record<string, unknown> } }).fee
          .tokenTransferFeeConfig,
        { finalityBpsFee: opts.feeBps, isEnabled: true },
      )
    const policy = v.policy as {
      connection: Record<string, unknown>
      rateLimit: {
        outbound: Record<string, unknown>
        inbound: Record<string, unknown>
        ftfOutbound: Record<string, unknown>
        ftfInbound: Record<string, unknown>
      }
      security: { current: Record<string, unknown> }
    }
    // the record's RATE_LIMIT: capacity 100, rate 1
    if (opts.inbound)
      Object.assign(policy.rateLimit.inbound, {
        enabled: true,
        capacity: bn(opts.inbound.capacity),
        rate: bn(opts.inbound.rate),
      })
    Object.assign(policy.rateLimit.outbound, {
      enabled: !opts.outboundDisabled,
      capacity: bn(opts.outboundCapacity ?? 100),
      rate: bn(opts.outboundRate ?? 1),
    })
    if (opts.allowedFinality)
      Object.assign(policy.connection, { allowedFinalityConfig: opts.allowedFinality })
    if (opts.ftfOutbound)
      Object.assign(policy.rateLimit.ftfOutbound, {
        enabled: true,
        capacity: bn(opts.ftfOutbound.capacity),
        rate: bn(opts.ftfOutbound.rate),
      })
    if (opts.ftfInbound)
      Object.assign(policy.rateLimit.ftfInbound, {
        enabled: true,
        capacity: bn(opts.ftfInbound.capacity),
        rate: bn(opts.ftfInbound.rate),
      })
    policy.security.current.outbound = opts.ccvs ?? []
    if (opts.inboundCcvs) Object.assign(policy.security.current, { inbound: opts.inboundCcvs })
    // 2i-e fixtures: an outbound CCV list pending from `activatesAt`
    if (opts.pendingCcvs)
      Object.assign(policy.security, {
        pending: {
          outbound: opts.pendingCcvs.outbound,
          inbound: opts.pendingCcvs.inbound ?? [],
          epoch: bn(2n),
          activatesAt: bn(opts.pendingCcvs.activatesAt),
        },
      })
    if (opts.hook)
      Object.assign(policy.security, {
        hook: {
          allowlist: opts.hook.allowlist ?? null,
          blocklist: opts.hook.blocklist ?? null,
          policyEngine: opts.hook.engine
            ? {
                program: opts.hook.engine.program,
                staticAccounts: opts.hook.engine.statics,
                writableStatics: 0,
                onSend: opts.hook.engine.onSend,
                onReceive: opts.hook.engine.onReceive,
              }
            : null,
        },
        ...(opts.hook.flags !== undefined && { hookFlags: opts.hook.flags }),
      })
    policy.connection.poolDataFormat = opts.format ? { long: {} } : { legacy32: {} }
    policy.connection.remotePools = (opts.remotePools ?? [POLICY_POOL]).map((pool) => ({
      address: { address: hex(pool) },
      allowLegacyPoolData: !!opts.policyPoolLegacy,
    }))
    if (opts.pending)
      Object.assign(policy.security, {
        pending: {
          outbound: opts.pending.outbound,
          inbound: opts.pending.inbound,
          epoch: bn(opts.pending.epoch),
          activatesAt: bn(opts.pending.activatesAt),
        },
      })
  })
  const fixed = Buffer.alloc(GROUP_CHAIN_POLICY_FIXED_LEN)
  account('GroupChainPolicy', body).copy(fixed, 0)
  return Buffer.concat([fixed, Buffer.from(opts.bitmap ?? [])])
}

export function policyChainData(
  classes: number,
  format: 0 | 1,
  opts: { group?: PublicKey; securityGeneration?: number; feeBps?: number } = {},
): Buffer {
  return account(
    'PolicyChainRecord',
    encodeType('PolicyChainRecord', (v) => {
      v.version = 1
      v.group = opts.group ?? GROUP
      v.policy = POLICY
      v.remoteChainSelector = bn(SEPOLIA)
      v.classes = classes
      v.securityGeneration = opts.securityGeneration ?? 0
      const sections = v.sections as {
        connection: Record<string, unknown>
        fee: { tokenTransferFeeConfig: Record<string, unknown> }
      }
      sections.connection.poolDataFormat = format ? { long: {} } : { legacy32: {} }
      if (opts.feeBps !== undefined)
        Object.assign(sections.fee.tokenTransferFeeConfig, {
          finalityBpsFee: opts.feeBps,
          destBytesOverhead: 32,
          isEnabled: true,
        })
    }),
  )
}

export type Accounts = Map<string, { data: Buffer; owner: PublicKey }>

/** The feature probes' instructions (`program.ts`), each run against a fresh group. */
const PROBE_TAGS = [
  'observe_group',
  'create_allowlist',
  'materialize_group_lanes',
  'close_group_lanes',
  'observe_group_role',
  'bind_group_member', // `parity2h` since S9a (Q1)
  'set_group_providers', // `parity2i` (2i P-H), S11
  'assign_member_policies', // `parity2iB1` (2i b1), S11 phase 2
  'group_fence', // `parity2iB2` (2i b2), S11 phase 3
  'sync_member_ccvs', // `parity2iB3a` (2i b3a), S11 phase 3
  'update_member_remote_tokens', // `parity2iD` (2i-d)
  'group_exit', // `parity2iG` (2i-g): `SweepFeeClaim` (variant 3) only
].map((n) => sighash('global', n))
/** `GroupExitAction::SweepFeeClaim`'s Borsh tag: the `parity2iG` probe's variant. */
const SWEEP_FEE_CLAIM_TAG = 3
/** The probe index of each stage's feature (`2h` from `parity2h` on). */
const STAGE_PROBE = {
  '2g': 4,
  all: 5,
  '2i': 6,
  '2i-b1': 7,
  '2i-b2': 8,
  '2i-b3a': 9,
  '2i-d': 10,
  '2i-g': 11,
} as const
/** What the feature probes answer: a stage, or `'all'` (a 2h program). */
export type ProbeFeatures = keyof typeof STAGE_PROBE

/**
 * A `simulateTransaction` answer for a feature probe (`AccountNotInitialized`: present), or
 * `undefined` when the transaction is no probe: its last instruction carries a probe tag and its
 * first account (the fresh group) is not among `accounts`.
 */
function probeAnswer(accounts: Accounts, tx: VersionedTransaction, features: ProbeFeatures) {
  const ixs = tx.message.compiledInstructions
  const ix = ixs[ixs.length - 1]
  if (!ix) return undefined
  const tag = Buffer.from(ix.data).subarray(0, 8)
  const at = PROBE_TAGS.findIndex((t) => t.equals(tag))
  const first = tx.message.staticAccountKeys[ix.accountKeyIndexes[0] ?? -1]
  if (at < 0 || !first || accounts.has(first.toBase58())) return undefined
  // 2i-g: only `group_exit(SweepFeeClaim)` probes; a 2i-g program answers FeeClaimRecordMissing
  // (6221), an older 2i one cannot deserialize the variant (102), a 2h one has no instruction
  if (at === STAGE_PROBE['2i-g']) {
    if (ix.data[8] !== SWEEP_FEE_CLAIM_TAG) return undefined
    const code =
      at > STAGE_PROBE[features] ? (STAGE_PROBE[features] >= STAGE_PROBE['2i'] ? 102 : 101) : 6221
    return {
      context: { slot: 100 },
      value: { err: { InstructionError: [ixs.length - 1, { Custom: code }] }, logs: [] },
    }
  }
  // a program answers InstructionFallbackNotFound to every probe of a later stage than its own: a
  // 2g program (61671e4) to parity2h, a 2h one (the default, `'all'`) to parity2i, 6b40498 to
  // parity2iB1, 15f978b to parity2iB2, b2 without b3a to parity2iB3a, 7915cf6 to parity2iD; f00a2e9
  // answers every probe
  const code = at > STAGE_PROBE[features] ? 101 : 3012
  return {
    context: { slot: 100 },
    value: { err: { InstructionError: [ixs.length - 1, { Custom: code }] }, logs: [] },
  }
}

/** A `ProgramData` header (variant 3, last-deploy slot 1): the probe cache key. */
function programDataHeader(): Buffer {
  const data = Buffer.alloc(45)
  data.writeUInt32LE(3, 0)
  data.writeBigUInt64LE(1n, 4)
  return data
}
export type TypeAndVersion = () => Promise<[string, string, string]>

export function chainWith(
  accounts: Accounts,
  opts: {
    failOn?: PublicKey
    typeAndVersion?: TypeAndVersion
    network?: string
    offRamps?: () => Promise<string[]>
    /** Answers `simulateTransaction` (the pool's views). */
    simulate?: (tx: VersionedTransaction) => Promise<unknown>
    /** Answers `getProgramAccounts`. */
    getProgramAccounts?: (program: PublicKey, config: unknown) => Promise<unknown>
    /** Counts `getMultipleAccountsInfo` calls. */
    calls?: { multi: number }
    /**
     * What the feature probes of `PROGRAM` answer: a 2h program (default, every feature up to
     * `parity2h`), a 2i program of a stage (`'2i'` 6b40498, `'2i-b1'` 15f978b, `'2i-b2'` b2,
     * `'2i-b3a'` 7915cf6, `'2i-d'` f00a2e9, `'2i-g'` f227fc7: every feature up to that stage's), a 2g program (no `parity2h`), or `'none'`: no
     * program data and no probe answers (the test mocks them itself). A test that puts
     * `PROGRAM`'s program data in `accounts` probes on its own too.
     */
    features?: ProbeFeatures | 'none'
  } = {},
): SolanaChain {
  const programData = deriveTokenPoolProgramDataPda(PROGRAM).toBase58()
  const features = accounts.has(programData) ? 'none' : (opts.features ?? 'all')
  const get = (key: PublicKey) => {
    if (opts.failOn?.equals(key)) throw new TypeError('fetch failed: 503')
    const a = accounts.get(key.toBase58())
    if (!a && features !== 'none' && key.toBase58() === programData)
      return { data: programDataHeader(), owner: PROGRAM, lamports: 1, executable: false }
    return a ? { ...a, lamports: 1, executable: false } : null
  }
  const simulate = opts.simulate
  const simulateTransaction = async (tx: VersionedTransaction, config?: unknown) => {
    const probe = features === 'none' ? undefined : probeAnswer(accounts, tx, features)
    if (probe) return probe
    // as an unmocked method fails
    if (!simulate) throw new TypeError('connection.simulateTransaction is not a function')
    return (simulate as (t: VersionedTransaction, c?: unknown) => Promise<unknown>)(tx, config)
  }
  const connection = {
    getAccountInfo: async (key: PublicKey) => get(key),
    getMultipleAccountsInfo: async (keys: PublicKey[]) => {
      if (opts.calls) opts.calls.multi++
      return keys.map(get)
    },
    getMultipleAccountsInfoAndContext: async (keys: PublicKey[]) => {
      if (opts.calls) opts.calls.multi++
      return { context: { slot: 100 }, value: keys.map(get) }
    },
    getSignaturesForAddress: async () => [],
    simulateTransaction,
    ...(opts.getProgramAccounts && { getProgramAccounts: opts.getProgramAccounts }),
  } as unknown as Connection
  const chain = new SolanaChain(connection, networkInfo(opts.network ?? 'solana-devnet'), {
    apiClient: null,
  })
  const routerType: TypeAndVersion = async () => ['CCIPRouter', '2.0.0', 'ccip-router 2.0.0']
  Object.assign(chain, {
    typeAndVersion: opts.typeAndVersion ?? routerType,
    getOffRampsForRouter: opts.offRamps ?? (async () => [OFFRAMP.toBase58()]),
  })
  return chain
}

export const CC_ADDR = deriveTokenPoolChainConfigPda(PROGRAM, SEPOLIA, MINT)
export const V2_ADDR = deriveTokenPoolChainConfigV2Pda(PROGRAM, SEPOLIA, MINT)
export const TAR = deriveTokenAdminRegistryPda(ROUTER, MINT)
export const GCP = poolGroupPdas.groupChain(PROGRAM, GROUP, SEPOLIA)
export const RECORD = poolGroupPdas.policyChain(PROGRAM, POLICY, SEPOLIA)
export type Extra = [PublicKey, Buffer, PublicKey?][]

/** The accounts of one lane of `PROGRAM` toward Sepolia. */
export function lane(
  opts: { iface?: number; cc?: Buffer; v2?: Buffer | null; extra?: Extra } = {},
) {
  const m: Accounts = new Map()
  const put = (k: PublicKey, data: Buffer, owner = PROGRAM) => m.set(k.toBase58(), { data, owner })
  put(STATE, stateData())
  put(TAR, registryData(opts.iface ?? 2), ROUTER)
  put(LUT, lutData([LUT, TAR, PROGRAM, STATE]), LUT_PROGRAM)
  put(
    SYSVAR_CLOCK_PUBKEY,
    clockData(),
    new PublicKey('Sysvar1111111111111111111111111111111111111'),
  )
  put(SOURCE_CHAIN, sourceChainData(20), OFFRAMP)
  if (opts.cc) put(CC_ADDR, opts.cc)
  if (opts.v2) put(V2_ADDR, opts.v2)
  for (const [k, d, owner] of opts.extra ?? []) put(k, d, owner)
  return m
}

/** A record's `PolicySections` (FEE 64-byte overhead, BPS 5/3; outbound bucket capacity 100). */
export function poolGroupSectionsFixture(): IdlPolicySections {
  const v = poolGroupsCoder.types.decode<IdlPolicySections>('PolicySections', Buffer.alloc(4096))
  Object.assign(v.fee.tokenTransferFeeConfig, {
    destBytesOverhead: 64,
    finalityBpsFee: 5,
    fastFinalityBpsFee: 3,
    isEnabled: true,
  })
  Object.assign(v.rateLimit.outbound, { enabled: true, capacity: bn(100), rate: bn(1) })
  return v
}

/** A follow-up's `inputs` field by name (the inputs are typed per op; tests read them generically). */
export const inputOf = (f: { inputs?: object } | undefined, key: string): unknown =>
  f?.inputs ? Reflect.get(f.inputs, key) : undefined

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/**
 * The nested object at `path` inside an `encodeType` patch value, to patch in place (review 57
 * n-5: typed, instead of an `as { … }` cast per test), e.g. `patchRecord(g, 'defaultPolicy',
 * 'security')`.
 * @throws TypeError if a step is not an object
 */
export function patchRecord(
  value: Record<string, unknown>,
  ...path: string[]
): Record<string, unknown> {
  let at: Record<string, unknown> = value
  for (const step of path) {
    const next: unknown = at[step]
    if (!isRecord(next)) throw new TypeError(`no object at ${path.join('.')} (${step})`)
    at = next
  }
  return at
}
