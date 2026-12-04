/**
 * TEST-ONLY: a fresh pool group grown to the 48-chain cap on a fork (S9e: the provider lock budget at
 * a 48-record default, the 48-chain scaling run). The first 24 chains come with `createPoolGroup`
 * (`initialChains`), the rest one `addPoolGroupChain` each; the 25th grows the group to the 48-chain
 * length (192 B, top-up only), measured here.
 */

import assert from 'node:assert/strict'

import type { Wallet as AnchorWallet } from '@coral-xyz/anchor'
import {
  type Connection,
  type Keypair,
  type TransactionInstruction,
  AddressLookupTableProgram,
  PublicKey,
  Transaction,
  sendAndConfirmTransaction,
} from '@solana/web3.js'

import { networkInfo } from '../../../../networks.ts'
import SELECTORS from '../../../../selectors.ts'
import { pollFork } from '../../../../solana/__tests__/surfpool.ts'
import type { SolanaTokenManager } from '../../index.ts'
import {
  LEGACY_MAX_POOL_GROUP_CHAINS,
  MAX_POOL_GROUP_CHAINS,
  poolGroupAccountLenForChains,
} from '../accounts.ts'

/** 48 distinct EVM testnet selectors (not deprecated), in a stable order. */
export function evmTestnetSelectors(n = MAX_POOL_GROUP_CHAINS): bigint[] {
  const all = Object.values(SELECTORS)
    .filter((s) => s.family === 'EVM' && s.network_type === 'TESTNET' && !s.deprecated)
    .map((s) => s.selector)
    // only selectors the SDK resolves (an address is parsed per chain family)
    .filter((selector) => {
      try {
        return networkInfo(selector).family === 'EVM'
      } catch {
        return false
      }
    })
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const unique = [...new Set(all)]
  assert.ok(unique.length >= n, `only ${unique.length} EVM testnet selectors`)
  return unique.slice(0, n)
}

/** What the 25th chain did to the group account. */
export type Growth25 = {
  lengthBefore: number
  lengthAfter: number
  lamportsBefore: number
  lamportsAfter: number
  /** The rent of the 48-chain length. */
  rentAfter: number
}

/**
 * Creates a group owned by the wallet's key and adds 48 chains.
 * @returns The group, its selectors and the 25th chain's growth.
 */
export async function createForkGroup48(
  cct: SolanaTokenManager,
  program: string,
  wallet: AnchorWallet,
  rateLimitDecimals = 9,
): Promise<{ group: string; selectors: bigint[]; growth: Growth25 }> {
  const selectors = evmTestnetSelectors()
  const created = await cct.createPoolGroup({
    poolProgramAddress: program,
    rateLimitDecimals,
    // a new group's owner holds no role: CONFIG_ROLE adds the chains and the policy records
    initialRoles: { CONFIG_ROLE: [wallet.publicKey.toBase58()] },
    initialChains: selectors.slice(0, LEGACY_MAX_POOL_GROUP_CHAINS),
    wallet,
  })
  const group = created.poolGroupAddress
  const ref = { poolProgramAddress: program, poolGroupAddress: group }
  const conn = cct.chain.connection
  const read = async () => (await conn.getAccountInfo(new PublicKey(group)))!
  const before = await read()
  assert.equal(
    before.data.length,
    poolGroupAccountLenForChains('group', LEGACY_MAX_POOL_GROUP_CHAINS),
  )
  let growth: Growth25 | undefined
  for (const [i, selector] of selectors.entries()) {
    if (i < LEGACY_MAX_POOL_GROUP_CHAINS) continue
    const pre = i === LEGACY_MAX_POOL_GROUP_CHAINS ? await read() : null
    await cct.addPoolGroupChain({ ...ref, remoteChainSelector: selector, wallet })
    if (pre) {
      const post = await read()
      growth = {
        lengthBefore: pre.data.length,
        lengthAfter: post.data.length,
        lamportsBefore: pre.lamports,
        lamportsAfter: post.lamports,
        rentAfter: await conn.getMinimumBalanceForRentExemption(post.data.length),
      }
    }
  }
  assert.ok(growth)
  return { group, selectors, growth }
}

/** Sends instructions signed by `signers` (the first pays), confirmed. */
export async function sendIxs(
  connection: Connection,
  signers: Keypair[],
  ...ixs: TransactionInstruction[]
): Promise<string> {
  return sendAndConfirmTransaction(connection, new Transaction().add(...ixs), signers, {
    commitment: 'confirmed',
  })
}

/**
 * A lookup table holding `addresses` (created and extended by `payer`), returned once a later slot
 * makes every entry usable.
 */
export async function createForkLookupTable(
  connection: Connection,
  payer: Keypair,
  addresses: readonly PublicKey[],
): Promise<PublicKey> {
  const recentSlot = await connection.getSlot('finalized')
  const [create, table] = AddressLookupTableProgram.createLookupTable({
    authority: payer.publicKey,
    payer: payer.publicKey,
    recentSlot,
  })
  await sendIxs(connection, [payer], create)
  for (let i = 0; i < addresses.length; i += 20)
    await sendIxs(
      connection,
      [payer],
      AddressLookupTableProgram.extendLookupTable({
        lookupTable: table,
        authority: payer.publicKey,
        payer: payer.publicKey,
        addresses: addresses.slice(i, i + 20) as PublicKey[],
      }),
    )
  const filled = await connection.getSlot('confirmed')
  await pollFork(
    async () => ({
      slot: await connection.getSlot('confirmed'),
      n: (await connection.getAddressLookupTable(table)).value?.state.addresses.length ?? 0,
    }),
    (x) => x.slot > filled + 1 && x.n === addresses.length,
    30_000,
  )
  return table
}
