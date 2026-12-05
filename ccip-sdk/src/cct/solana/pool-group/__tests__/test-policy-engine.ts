/**
 * TEST-ONLY: the rebuilt test policy engine on a Surfpool fork (design S9 §5.2 step 8): the program
 * placed at its Devnet id with the loader (as the 2h pool), and its `Rules` accounts written with
 * an encoder generated from its IDL (`test-policy-engine-idl.ts`). Never part of the SDK.
 *
 * The binary is `test_policy_engine-devnet-7b2843b-sbfv3.so` (chainlink-ccip-solana-2h `7b2843b`
 * with the Devnet `declare_id!` hunk, built for sBPFv3 with Agave 4.3.2 `cargo-build-sbf --arch v3`,
 * as Devnet requires since SIMD-0500; provenance in its `.BUILD.md`), overridable with
 * `TEST_POLICY_ENGINE_SO`.
 */

import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import {
  type Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js'
import BN from 'bn.js'

import { type ForkUpgrade, upgradeForkProgram } from '../../../../solana/__tests__/surfpool.ts'
import { sizedCoder } from '../../../../solana/coder.ts'
import { IDL } from './test-policy-engine-idl.ts'

/** The Devnet test policy engine. */
export const TEST_POLICY_ENGINE = new PublicKey('6iuNYxUmSvhJUpr7foLyPAeVGK9gbbzUVeMXcYoSxkdb')

/** The engine binary at the 2h final ref, Devnet id. */
export const TEST_POLICY_ENGINE_SO =
  process.env.TEST_POLICY_ENGINE_SO ??
  join(
    homedir(),
    'projects/docs-cct-foundry-notes/solana-groups/artifacts/test_policy_engine-devnet-7b2843b-sbfv3.so',
  )
/** Its pinned sha256 (240,440 bytes). */
export const TEST_POLICY_ENGINE_SHA256 =
  'd6a76a336fdf37c50e08289336b43538211106ca14763508a245afc6e0088bfe'

/** Whether the engine binary is present; a requested fork run without it fails loudly. */
export const hasTestEngineBinary = (): boolean => {
  if (existsSync(TEST_POLICY_ENGINE_SO)) return true
  if (process.env.FORK_TESTS || process.env.TEST_POLICY_ENGINE_SO)
    throw new Error(
      `fork tests requested, but the test engine is missing: ${TEST_POLICY_ENGINE_SO}`,
    )
  return false
}

/** The loader's ProgramData header (`UpgradeableLoaderState::ProgramData`). */
const PROGRAM_DATA_HEADER = 45

/** Upgrades the fork's Devnet test engine to the pinned build (the loader path of the 2h pool). */
export async function upgradeForkTestEngine(connection: Connection): Promise<ForkUpgrade> {
  const authority = Keypair.generate()
  const sig = await connection.requestAirdrop(authority.publicKey, 10 * LAMPORTS_PER_SOL)
  await connection.confirmTransaction(sig, 'confirmed')
  const so = readFileSync(TEST_POLICY_ENGINE_SO)
  const [programData] = PublicKey.findProgramAddressSync(
    [TEST_POLICY_ENGINE.toBuffer()],
    new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'),
  )
  return upgradeForkProgram(connection, {
    program: TEST_POLICY_ENGINE,
    so,
    authority,
    sha256: TEST_POLICY_ENGINE_SHA256,
    ready: async () => {
      const info = await connection.getAccountInfo(programData)
      return !!info?.data.subarray(PROGRAM_DATA_HEADER, PROGRAM_DATA_HEADER + so.length).equals(so)
    },
  })
}

/** `RulesSettings` (the engine's deny list, caps and trust). */
export type TestRulesSettings = {
  denied?: PublicKey[]
  amountCap?: bigint
  refuseAttach?: boolean
  failDetach?: boolean
  poolProgram: PublicKey
  group: PublicKey
  volumeCap?: bigint
}

/** `RulesProvider` (the pool-data provider modes). */
export type TestRulesProvider = {
  providePoolData?: Buffer | null
  requiredAdditional?: Buffer | null
  foreignReturnData?: boolean
  eraseReturnData?: boolean
  omitMarker?: boolean
}

const coder = sizedCoder(IDL)

const settingsArg = (s: TestRulesSettings) => ({
  denied: s.denied ?? [],
  amountCap: new BN(String(s.amountCap ?? 0n)),
  refuseAttach: s.refuseAttach ?? false,
  failDetach: s.failDetach ?? false,
  poolProgram: s.poolProgram,
  group: s.group,
  volumeCap: new BN(String(s.volumeCap ?? 0n)),
})

/** The rules PDA `[b"rules", rulesId]`. */
export const rulesAddress = (rulesId: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync(
    [Buffer.from('rules'), rulesId.toBuffer()],
    TEST_POLICY_ENGINE,
  )[0]

/** `init_rules`: the signer becomes the rules' admin. */
export function initRulesIx(
  admin: PublicKey,
  rulesId: PublicKey,
  settings: TestRulesSettings,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: TEST_POLICY_ENGINE,
    keys: [
      { pubkey: rulesAddress(rulesId), isSigner: false, isWritable: true },
      { pubkey: admin, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: coder.instruction.encode('initRules', {
      params: { rulesId, settings: settingsArg(settings) },
    }),
  })
}

/** `set_rules` (admin only). */
export function setRulesIx(
  admin: PublicKey,
  rules: PublicKey,
  settings: TestRulesSettings,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: TEST_POLICY_ENGINE,
    keys: [
      { pubkey: rules, isSigner: false, isWritable: true },
      { pubkey: admin, isSigner: true, isWritable: false },
    ],
    data: coder.instruction.encode('setRules', { settings: settingsArg(settings) }),
  })
}

/** `set_provider` (admin only; grows a rules account written before the provider settings). */
export function setProviderIx(
  admin: PublicKey,
  rules: PublicKey,
  provider: TestRulesProvider,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: TEST_POLICY_ENGINE,
    keys: [
      { pubkey: rules, isSigner: false, isWritable: true },
      { pubkey: admin, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: coder.instruction.encode('setProvider', {
      provider: {
        providePoolData: provider.providePoolData ?? null,
        requiredAdditional: provider.requiredAdditional ?? null,
        foreignReturnData: provider.foreignReturnData ?? false,
        eraseReturnData: provider.eraseReturnData ?? false,
        omitMarker: provider.omitMarker ?? false,
      },
    }),
  })
}
