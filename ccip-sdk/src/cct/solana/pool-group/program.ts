/**
 * Program client and feature probe of the Solana pool-groups program (design §6.2).
 *
 * `type_version` is `2.1.0` upstream and in the fork, and one program ID is upgraded in place
 * through the pool-group stages, so features are probed per instruction: simulate the newest
 * instruction a feature brings against a missing account. `Custom(101)` (fallback not found) =
 * absent; `AccountNotInitialized` (3012) = present; anything else is unknown and fails closed.
 *
 * @packageDocumentation
 */

import { BN } from '@coral-xyz/anchor'
import {
  type AccountMeta,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'
import { memoize } from 'micro-memoize'

import { newProgram } from '../../../solana/coder.ts'
import { IDL as POOL_GROUPS_BASE_IDL } from '../../../solana/idl/pool-groups-f227fc7/BASE_TOKEN_POOL.ts'
import { IDL as POOL_GROUPS_BURN_MINT_IDL } from '../../../solana/idl/pool-groups-f227fc7/BURN_MINT_TOKEN_POOL.ts'
import type { SolanaChain } from '../../../solana/index.ts'
import {
  SIMULATION_PAYER,
  customInstructionErrorCode,
  getAccountInfoFresh,
  getInstructionError,
  isSimulationFailure,
  simulateTransaction,
  simulationProvider,
} from '../../../solana/utils.ts'
import { CCTOperationUnsupportedError } from '../../errors.ts'
import { deriveEventAuthorityPda, deriveTokenPoolProgramDataPda } from '../programs/token-pool.ts'
import {
  type PoolGroupFeature,
  type PoolGroupProgramStage,
  POOL_GROUP_FEATURES,
  POOL_GROUP_PROGRAM_STAGES,
} from './types.ts'

export type { PoolGroupProgramStage } from './types.ts'

/** Base-pool types the burn-mint IDL does not repeat (event-only types since 2h, e.g. `LaneMigrationCase`). */
const BASE_ONLY_TYPES = POOL_GROUPS_BASE_IDL.types.filter(
  (t) => !POOL_GROUPS_BURN_MINT_IDL.types.some((b) => b.name === t.name),
)

/**
 * The pool-groups IDL with the base pool's events, errors and event-only types, composed as
 * `composeTokenPoolIdl` composes the canonical pools. It is not reused: that helper swaps in the
 * 1.6 base types and widens the type, which loses the typed `Program` methods; this IDL already
 * carries its types.
 * @internal
 */
export const POOL_GROUPS_PROGRAM_IDL = {
  ...POOL_GROUPS_BURN_MINT_IDL,
  types: [...POOL_GROUPS_BURN_MINT_IDL.types, ...BASE_ONLY_TYPES],
  events: POOL_GROUPS_BASE_IDL.events,
  errors: [...POOL_GROUPS_BASE_IDL.errors, ...POOL_GROUPS_BURN_MINT_IDL.errors],
}

/**
 * Creates an Anchor Program client for a pool-groups program.
 *
 * @param chain - The Solana chain.
 * @param poolProgram - The pool program (`poolProgramAddress`).
 * @param payer - Fee payer for simulations and the provider wallet.
 * @returns The program client.
 * @internal
 */
export function createPoolGroupProgram(
  chain: SolanaChain,
  poolProgram: PublicKey,
  payer: PublicKey = SIMULATION_PAYER,
) {
  return newProgram(POOL_GROUPS_PROGRAM_IDL, poolProgram, simulationProvider(chain, payer))
}

/** `ix` rebuilt with `keys` (instructions are never mutated: a proposal may hold them). @internal */
export const withInstructionKeys = (
  ix: TransactionInstruction,
  keys: readonly AccountMeta[],
): TransactionInstruction =>
  new TransactionInstruction({ programId: ix.programId, keys: [...keys], data: ix.data })

/** `ix` with `key` writable: a signer that pays (a new grant, commitment or config, 2i). @internal */
export const withWritableKey = (
  ix: TransactionInstruction,
  key: PublicKey,
): TransactionInstruction =>
  withInstructionKeys(
    ix,
    ix.keys.map((k) => (k.pubkey.equals(key) ? { ...k, isWritable: true } : k)),
  )

/** `InstructionFallbackNotFound`: the program has no such instruction. */
const ABSENT = 101
/** `InstructionDidNotDeserialize`: the instruction exists with an older argument layout. */
const OLD_LAYOUT = 102
/** `AccountNotInitialized`: the instruction ran into the missing account, so it exists. */
const PRESENT = 3012
/**
 * `FeeClaimRecordMissing`: the 2i-g `group_exit(SweepFeeClaim)` probe ran into a system-owned
 * `exit_notice` (`load_exit_claim`, `fee_claim.rs`), so the variant exists (`parity2iG`).
 */
const FEE_CLAIM_RECORD_MISSING = 6221

// `UpgradeableLoaderState::ProgramData`: u32 variant (3), then the u64 slot of the last deploy
const PROGRAM_DATA_VARIANT = 3
const PROGRAM_DATA_SLOT_OFFSET = 4
const PROGRAM_DATA_HEADER_LEN = 45

/** The probe instruction of each feature, against a fresh (missing) group. */
async function probeInstruction(
  chain: SolanaChain,
  poolProgram: PublicKey,
  feature: PoolGroupFeature,
): Promise<TransactionInstruction> {
  const program = createPoolGroupProgram(chain, poolProgram)
  const group = Keypair.generate().publicKey
  const eventAuthority = deriveEventAuthorityPda(poolProgram)
  const lanes = {
    group,
    groupChainPolicy: Keypair.generate().publicKey,
    groupRegistry: Keypair.generate().publicKey,
    authority: SIMULATION_PAYER,
    systemProgram: SystemProgram.programId,
    eventAuthority,
    program: poolProgram,
  }
  switch (feature) {
    case 'groups':
      return program.methods.observeGroup().accountsStrict({ group }).instruction()
    case 'hooks':
      return program.methods
        .createAllowlist({
          listId: Keypair.generate().publicKey,
          enabled: false,
          admin: SIMULATION_PAYER,
        })
        .accountsStrict({
          group,
          allowlist: Keypair.generate().publicKey,
          authority: SIMULATION_PAYER,
          systemProgram: SystemProgram.programId,
          eventAuthority,
          program: poolProgram,
        })
        .instruction()
    case 'drivenLanes':
      return program.methods.materializeGroupLanes(new BN(1)).accountsStrict(lanes).instruction()
    case 'roles':
      return program.methods
        .observeGroupRole({ role: { config: {} } })
        .accountsStrict({ group })
        .instruction()
    case 'drivenLanesV2Layout':
      // the older layout's `by_token_owner: bool` cannot decode 2
      return program.methods
        .closeGroupLanes(new BN(1), { recordCount: 2 })
        .accountsStrict(lanes)
        .instruction()
    case 'parity2h':
      // `bind_group_member` (2h group 3, S9 Q1): only the final 2h program is ever deployed, so a
      // group 1-2 build (5c9cfb9, with `set_parity_cutover` but no membership) reads as "not 2h",
      // which is right: the SDK's writes would fail on it
      return program.methods
        .bindGroupMember()
        .accountsStrict({
          group,
          groupMember: Keypair.generate().publicKey,
          state: Keypair.generate().publicKey,
          groupRegistry: Keypair.generate().publicKey,
          authority: SIMULATION_PAYER,
          systemProgram: SystemProgram.programId,
          eventAuthority,
          program: poolProgram,
        })
        .instruction()
    case 'parity2iB1':
      // `assign_member_policies` (2i b1, on `GroupWrite`): the group is its first account, so a b1
      // program answers AccountNotInitialized; a 2i program before b1 has no such instruction
      return program.methods
        .assignMemberPolicies({
          policyType: { connection: {} },
          policyId: null,
          previousPolicyId: null,
          recordCount: 0,
        })
        .accountsStrict({
          group,
          authority: SIMULATION_PAYER,
          eventAuthority,
          program: poolProgram,
        })
        .instruction()
    case 'parity2iB2':
      // `group_fence` (2i b2): the group is its first account, so a b2 program answers
      // AccountNotInitialized; a program before b2 has no such instruction
      return program.methods
        .groupFence({ createSync: { graceSecs: null } })
        .accountsStrict({
          group,
          groupSync: Keypair.generate().publicKey,
          authority: SIMULATION_PAYER,
          systemProgram: SystemProgram.programId,
          eventAuthority,
          program: poolProgram,
        })
        .instruction()
    case 'parity2iB3a':
      // `sync_member_ccvs` (2i b3a): the group is its first account; a program before b3a has no
      // such instruction
      return program.methods
        .syncMemberCcvs({ policyId: null, recordCount: 0, members: [] })
        .accountsStrict({
          group,
          payer: SIMULATION_PAYER,
          systemProgram: SystemProgram.programId,
          eventAuthority,
          program: poolProgram,
        })
        .instruction()
    case 'parity2iD':
      // `update_member_remote_tokens` (2i-d, on `GroupMembers`): the group is its first account, so
      // a 2i-d program answers AccountNotInitialized; a program before 2i-d has no such instruction
      return program.methods
        .updateMemberRemoteTokens({
          mint: PublicKey.default,
          remove: [],
          set: [],
          rentReceiver: null,
          uniform: { keep: {} },
        })
        .accountsStrict({
          group,
          groupRegistry: Keypair.generate().publicKey,
          groupApprover: null,
          authority: SIMULATION_PAYER,
          systemProgram: SystemProgram.programId,
          eventAuthority,
          program: poolProgram,
        })
        .instruction()
    case 'parity2iG':
      // `group_exit(SweepFeeClaim)` (2i-g, as the program's Go harness probes): `load_exit_claim`
      // refuses the fresh (system-owned) `exit_notice` first, `FeeClaimRecordMissing` (6221); a 2i
      // program before 2i-g cannot deserialize the variant (102), a 2h one has no `group_exit` (101)
      return program.methods
        .groupExit({ sweepFeeClaim: {} })
        .accountsStrict({
          group,
          state: Keypair.generate().publicKey,
          exitNotice: Keypair.generate().publicKey,
          authority: SIMULATION_PAYER,
          systemProgram: SystemProgram.programId,
          eventAuthority,
          program: poolProgram,
        })
        .instruction()
    case 'parity2i':
      // `set_group_providers` (2i P-H, on `GroupWrite`): the group is its first account, so a 2i
      // program answers AccountNotInitialized; a 2h program has no such instruction
      return program.methods
        .setGroupProviders({ uidFactory: { factory: null } })
        .accountsStrict({
          group,
          authority: SIMULATION_PAYER,
          eventAuthority,
          program: poolProgram,
        })
        .instruction()
  }
}

/** Probes one feature: present, absent, or throws when the answer is unknown. */
async function probe(
  chain: SolanaChain,
  poolProgram: PublicKey,
  feature: PoolGroupFeature,
): Promise<boolean> {
  let ix
  try {
    ix = await probeInstruction(chain, poolProgram, feature)
  } catch (cause) {
    // the vendored IDL and the probe's account list disagree: an SDK defect, not a program answer
    throw new CCTOperationUnsupportedError('getPoolGroupFeatures', 'unknown', {
      cause: cause instanceof Error ? cause : undefined,
      context: {
        poolProgram: poolProgram.toBase58(),
        feature,
        reason: 'the probe cannot be built',
      },
    })
  }
  let code: number | undefined
  let detail: unknown
  try {
    await simulateTransaction(chain, { payerKey: SIMULATION_PAYER, instructions: [ix] })
  } catch (err) {
    // transport failures are not answers
    if (!isSimulationFailure(err)) throw err
    code = customInstructionErrorCode(err)
    detail = getInstructionError(err)?.error ?? (err instanceof Error ? err.message : err)
  }
  if (feature === 'parity2iG') {
    // a variant probe: its own present code, and an older `group_exit` (102) or none (101) absent
    if (code === FEE_CLAIM_RECORD_MISSING) return true
    if (code === ABSENT || code === OLD_LAYOUT) return false
  } else if (code === PRESENT) return true
  if (code === ABSENT || (feature === 'drivenLanesV2Layout' && code === OLD_LAYOUT)) return false
  throw new CCTOperationUnsupportedError('getPoolGroupFeatures', 'unknown', {
    context: {
      poolProgram: poolProgram.toBase58(),
      feature,
      reason: `the probe of ${feature} answered ${JSON.stringify(detail ?? 'success')}, neither present (${feature === 'parity2iG' ? FEE_CLAIM_RECORD_MISSING : PRESENT}) nor absent (101${feature === 'parity2iG' || feature === 'drivenLanesV2Layout' ? ' or 102' : ''})`,
    },
  })
}

/**
 * The slot of a program's last deploy, the probe cache key: an upgrade in place changes the
 * features. Reads only the program data header.
 */
async function lastDeploySlot(chain: SolanaChain, poolProgram: PublicKey): Promise<bigint> {
  const info = await getAccountInfoFresh(
    chain.connection,
    deriveTokenPoolProgramDataPda(poolProgram),
    {
      dataSlice: { offset: 0, length: PROGRAM_DATA_HEADER_LEN },
    },
  )
  if (
    !info ||
    // a malformed answer (no data) is no program data either
    !Buffer.isBuffer(info.data) ||
    info.data.length < PROGRAM_DATA_SLOT_OFFSET + 8 ||
    info.data.readUInt32LE(0) !== PROGRAM_DATA_VARIANT
  )
    throw new CCTOperationUnsupportedError('getPoolGroupFeatures', 'unknown', {
      context: {
        poolProgram: poolProgram.toBase58(),
        reason: 'the pool program has no upgradeable program data to key the feature probe on',
      },
    })
  return info.data.readBigUInt64LE(PROGRAM_DATA_SLOT_OFFSET)
}

const probeOne = (chain: SolanaChain, program: string, _slot: bigint, feature: PoolGroupFeature) =>
  probe(chain, new PublicKey(program), feature)

const caches = new WeakMap<SolanaChain, typeof probeOne>()

/** The chain's memoised probe (by program, last-deploy slot and feature). */
function probeCache(chain: SolanaChain): typeof probeOne {
  let cached = caches.get(chain)
  if (!cached) {
    cached = memoize(probeOne, { async: true, maxArgs: 4, maxSize: 100 })
    caches.set(chain, cached)
  }
  return cached
}

/**
 * Probes which pool-group features `poolProgram` has, cached per chain by program, last-deploy slot
 * and feature.
 *
 * @param chain - The Solana chain.
 * @param poolProgram - The pool program.
 * @param opts - `groupExists`: a `Group` was decoded at a PDA of this program, which proves
 *   `groups` and skips its probe.
 * @returns The present features, in {@link POOL_GROUP_FEATURES} order.
 * @throws {@link CCTOperationUnsupportedError} when a probe answers neither present nor absent (a
 *   missing simulation payer, a non-executable program), or the program has no program data
 * @throws the RPC's errors, unchanged
 * @internal
 */
export async function getPoolGroupProgramFeatures(
  chain: SolanaChain,
  poolProgram: PublicKey,
  opts: { groupExists?: boolean } = {},
): Promise<PoolGroupFeature[]> {
  const cached = probeCache(chain)
  const slot = await lastDeploySlot(chain, poolProgram)
  const present: PoolGroupFeature[] = []
  for (const feature of POOL_GROUP_FEATURES)
    if (
      (feature === 'groups' && opts.groupExists) ||
      (await cached(chain, poolProgram.toBase58(), slot, feature))
    )
      present.push(feature)
  return present
}

/**
 * Whether `poolProgram` is at 2h (`parity2h`): one probe, memoised per last-deploy slot.
 * @throws {@link CCTOperationUnsupportedError} if the probe answers neither present nor absent
 * @throws the RPC's errors, unchanged
 * @internal
 */
export async function hasParity2h(chain: SolanaChain, poolProgram: PublicKey): Promise<boolean> {
  const slot = await lastDeploySlot(chain, poolProgram)
  return probeCache(chain)(chain, poolProgram.toBase58(), slot, 'parity2h')
}

/**
 * The probe feature that proves each stage (a 2g program answers `roles`). 2i-e (the mint CCV copy's
 * ninth set, chainlink-ccip-solana 19508f7) adds no instruction and `type_version` is shared by
 * every increment, so no probe tells it from 2i-d (review 46-B m-7, R1.3): a `2i-d` answer is
 * planned with 2i-e rules (9aa10b7 was never deployed; Devnet goes from 2h to 2i in one upgrade),
 * and the error names and event layout come from the vendored IDL, never an on-chain IDL account.
 * A pre-2i-e writer shows only passively: its `MintCcvsSynced` lacks `entries_dropped`.
 */
const STAGE_FEATURE: Readonly<Record<PoolGroupProgramStage, PoolGroupFeature>> = {
  '2g': 'roles',
  '2h': 'parity2h',
  '2i': 'parity2i',
  '2i-b1': 'parity2iB1',
  '2i-b2': 'parity2iB2',
  '2i-b3a': 'parity2iB3a',
  '2i-d': 'parity2iD',
  '2i-g': 'parity2iG',
}

/** Whether `stage` is `min` or later ({@link POOL_GROUP_PROGRAM_STAGES} order). @internal */
export const stageAtLeast = (stage: PoolGroupProgramStage, min: PoolGroupProgramStage): boolean =>
  POOL_GROUP_PROGRAM_STAGES.indexOf(stage) >= POOL_GROUP_PROGRAM_STAGES.indexOf(min)

/**
 * The stage of a pool-groups program: the newest stage whose feature it answers, probed newest
 * first (a 2i program proves 2h without its own probe). Every stage-dependent encoding keys on it,
 * never on the SDK version; a later group (b1, b2, b3a) appends its stage to
 * {@link POOL_GROUP_PROGRAM_STAGES} and its feature here. Memoised per last-deploy slot, so an
 * upgrade in place re-probes.
 *
 * @returns The stage; `'2g'` for a program without `parity2h`.
 * @throws {@link CCTOperationUnsupportedError} if a probe answers neither present nor absent
 * @throws the RPC's errors, unchanged
 * @internal
 */
export async function poolGroupProgramStage(
  chain: SolanaChain,
  poolProgram: PublicKey,
): Promise<PoolGroupProgramStage> {
  const slot = await lastDeploySlot(chain, poolProgram)
  const cached = probeCache(chain)
  for (const stage of [...POOL_GROUP_PROGRAM_STAGES].reverse())
    if (stage === '2g' || (await cached(chain, poolProgram.toBase58(), slot, STAGE_FEATURE[stage])))
      return stage
  return '2g'
}

/** What to do to reach each stage, for the refusal. */
const STAGE_REMEDY: Readonly<Record<PoolGroupProgramStage, string>> = {
  '2g': 'upgrade the pool program',
  '2h': 'upgrade it to 2h, or write with an SDK release from before pool-group 2h support',
  '2i': 'upgrade it to 2i first',
  '2i-b1': 'upgrade it to the 2i release with b1 (named lane modes and member assignment) first',
  '2i-b2': 'upgrade it to the 2i release with b2 (fenced groups and paged group-wide writes) first',
  '2i-b3a': 'upgrade it to the 2i release with b3a (the mint-level CCV copy) first',
  '2i-d':
    'upgrade it to the 2i release with 2i-d (update_member_remote_tokens, in-place members) first',
  '2i-g':
    'upgrade it to the 2i release with 2i-g (the fee claim of a former group: drain, release, escrow) first',
}

/**
 * Refuses what only a program at `min` or later decodes (a new instruction, variant or account
 * list) when `stage` is earlier.
 *
 * @param stage - The program's stage ({@link poolGroupProgramStage}).
 * @param min - The stage `what` needs.
 * @param poolProgram - The pool program, for the error.
 * @param operation - The write, for the error.
 * @param what - What needs it, for the error.
 * @throws {@link CCTOperationUnsupportedError} (`missing`, the stage's feature) otherwise
 * @internal
 */
export function requireStage(
  stage: PoolGroupProgramStage,
  min: PoolGroupProgramStage,
  poolProgram: PublicKey,
  operation: string,
  what: string,
): void {
  if (stageAtLeast(stage, min)) return
  throw new CCTOperationUnsupportedError(operation, 'missing', {
    context: {
      poolProgram: poolProgram.toBase58(),
      feature: STAGE_FEATURE[min],
      reason: `${what} needs the ${min} pool program; this one is at stage ${stage}: ${STAGE_REMEDY[min]}`,
    },
  })
}
