/**
 * The multi-token pool release bytecode (`2.1.0`) is pinned to chainlink-ccip `fafa17ca`
 * (chainlink-ccip#2426). Offline, and independent of the files under test: `manifest.json` (committed
 * once, reviewed) names each file's contract, gobinding source, that source's git blob id and the
 * sha256 of its bytes. Each file's header and its generator check must match the manifest, and its
 * bytes must hash to the manifest's sha256: forging the bytes, the sha and the blob id together
 * still needs a change to the manifest, which a reviewer sees. The deploy table must hand each
 * contract type the bytes of that type's own file.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import {
  type MultiTokenPoolContractType,
  MultiTokenPoolVersion,
} from '../../../multi-token-pool/contracts.ts'
import { getMultiTokenPoolArtifact } from '../../../multi-token-pool/deploy-artifacts.ts'

const DIR = import.meta.dirname
const files = readdirSync(DIR).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
const manifest = JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8')) as {
  commit: string
  files: Record<string, { contract: string; source: string; blob: string; sha256: string }>
}

describe('MTTP bytecode pins (2.1.0, chainlink-ccip fafa17ca)', () => {
  it('vendors exactly the nine contracts the manifest pins, at its commit', () => {
    assert.equal(manifest.commit, 'fafa17caebe4ddb0b36248c7eb52e817cced31df')
    assert.deepEqual(files.sort(), Object.keys(manifest.files).sort())
    assert.equal(files.length, 9)
  })

  for (const file of files)
    it(`${file}: its header, its generator check and its bytes match the manifest`, async () => {
      const pin = manifest.files[file]!
      const source = readFileSync(join(DIR, file), 'utf8')
      // the file is the contract's own: its name is the gobinding's, kebab-cased
      const snake = pin.source.match(/\/([a-z0-9_]+)\/\1\.go$/)?.[1]
      assert.equal(file, `${snake!.replace(/_/g, '-')}.ts`)
      assert.match(source, new RegExp(`^ \\* ${pin.contract} creation bytecode`, 'm'))
      assert.ok(source.includes(` * source: ${pin.source}\n`), 'the header records the source')
      assert.ok(source.includes(` * blob: ${pin.blob}\n`), 'the header records the blob id')
      assert.ok(source.includes(` * sha256: ${pin.sha256}\n`), 'the header records the sha256')
      assert.ok(
        source.includes(`if (blob !== '${pin.blob}')`),
        'the generator refuses another blob',
      )
      assert.ok(
        source.includes(`chainlink-ccip/raw/${manifest.commit}/${pin.source}')`),
        'the generator fetches the pinned source at the pinned commit',
      )
      const { default: bytecode } = (await import(join(DIR, file))) as { default: string }
      assert.match(bytecode, /^0x[0-9a-f]+$/)
      assert.equal(createHash('sha256').update(bytecode).digest('hex'), pin.sha256)
    })

  it('the deploy table hands each contract type its own file’s bytes (E9 review M5)', async () => {
    for (const [file, pin] of Object.entries(manifest.files)) {
      const { default: bytecode } = (await import(join(DIR, file))) as { default: string }
      const artifact = getMultiTokenPoolArtifact(
        pin.contract as MultiTokenPoolContractType,
        MultiTokenPoolVersion.V2_1_0,
      )
      assert.equal(artifact.contract, pin.contract)
      assert.equal(artifact.bytecode, bytecode, `${pin.contract} deploys the bytes of ${file}`)
    }
  })
})

describe('MTTP deploys default to the release (2.1.0)', () => {
  it('the default artifact is the 2.1.0 file, not the 2.1.0-dev one', async () => {
    for (const [file, pin] of Object.entries(manifest.files)) {
      const { default: bytecode } = (await import(join(DIR, file))) as { default: string }
      const type = pin.contract as MultiTokenPoolContractType
      assert.equal(getMultiTokenPoolArtifact(type).bytecode, bytecode)
      assert.notEqual(
        getMultiTokenPoolArtifact(type, MultiTokenPoolVersion.V2_1_0_DEV).bytecode,
        bytecode,
        `${file}: the release bytes differ from the pre-release (the version string)`,
      )
    }
  })
})
