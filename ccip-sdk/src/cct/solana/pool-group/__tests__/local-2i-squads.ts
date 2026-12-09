/**
 * TEST-ONLY Squads v4 helpers of the 2i gate (F-6, note 40): validator args that load the Squads v4
 * program at its real id (`SQDS4ep6…`, a binary dumped read-only from Devnet, or `SQUADS_V4_SO`)
 * and preload its `ProgramConfig` (fee 0, a throwaway treasury), which only Squads' hard-coded
 * initializer could otherwise create. Pass {@link squadsArgs} as `startLocal2i({ extraArgs })`.
 */

import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { PublicKey } from '@solana/web3.js'

import { GATE_DIR } from './local-2i.ts'

/**
 * The Squads v4 program at its real id (`SQDS4ep6…`): the Devnet binary, dumped read-only into the
 * gate directory (`programs/squads_v4_devnet.so`), or `SQUADS_V4_SO`. A local build carries the
 * `testing`-feature id and refuses to run at `SQDS4ep6…` (`DeclaredProgramIdMismatch`).
 */
export const SQUADS_SO =
  process.env.SQUADS_V4_SO ?? join(GATE_DIR, 'programs', 'squads_v4_devnet.so')

/** Validator args that load Squads v4 and its `ProgramConfig` (written into `work`). */
export function squadsArgs(
  work: string,
  programId: string,
  configPda: string,
  treasury: string,
): string[] {
  const disc = createHash('sha256').update('account:ProgramConfig').digest().subarray(0, 8)
  const data = Buffer.concat([
    disc,
    new PublicKey(treasury).toBuffer(), // authority (unused here)
    Buffer.alloc(8), // multisig_creation_fee: 0
    new PublicKey(treasury).toBuffer(),
    Buffer.alloc(64),
  ])
  const file = join(work, 'squads-program-config.json')
  writeFileSync(
    file,
    JSON.stringify({
      pubkey: configPda,
      account: {
        lamports: 10_000_000,
        data: [data.toString('base64'), 'base64'],
        owner: programId,
        executable: false,
        rentEpoch: 0,
        space: data.length,
      },
    }),
  )
  return ['--bpf-program', programId, SQUADS_SO, '--account', configPda, file]
}
