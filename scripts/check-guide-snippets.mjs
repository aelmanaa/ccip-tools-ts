#!/usr/bin/env node
/**
 * Typechecks the TypeScript code blocks of SDK guides (.md/.mdx) against the SDK's source, with the
 * SDK's strict compiler options.
 *
 *   node scripts/check-guide-snippets.mjs [--allow-empty] <file or glob>...
 *
 * Each guide becomes one module: its ```typescript / ```ts blocks are joined in order, the way a
 * reader runs them top to bottom, so a later block may use what an earlier one declared. Imports of
 * `@chainlink/ccip-sdk` and its subpaths resolve to the workspace source, so no build is needed.
 * Blocks are typechecked only, never run.
 *
 * A deliberately partial block opts out with `no-check` in its info string (```typescript no-check)
 * and is counted in the output. Errors are reported at the guide's own file and line. With
 * `--allow-empty`, no matching guide is not an error (a glob for guides not written yet).
 */
import { spawnSync } from 'node:child_process'
import { globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const allowEmpty = process.argv.includes('--allow-empty')
const args = process.argv.slice(2).filter((a) => a !== '--allow-empty')
if (!args.length) {
  console.error('usage: check-guide-snippets.mjs <file or glob>...')
  process.exit(2)
}
const files = [...new Set(args.flatMap((a) => globSync(a, { cwd: root })))].sort((x, y) => x.localeCompare(y))
if (!files.length) {
  console.error(`check:guides: no guide matches ${args.join(' ')}`)
  process.exit(allowEmpty ? 0 : 2)
}

const FENCE = /^```(typescript|ts)\b(.*)$/
const work = join(root, '.guide-snippets')
rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })

/** Per generated module: its source guide, and for each module line the guide line it came from. */
const maps = new Map()
let checked = 0
let optedOut = 0
for (const file of files) {
  const lines = readFileSync(join(root, file), 'utf8').split('\n')
  const out = []
  const origin = []
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE.exec(lines[i])
    if (!open) continue
    const skip = /\bno-check\b/.test(open[2])
    let j = i + 1
    for (; j < lines.length && !/^```\s*$/.test(lines[j]); j++) {
      if (skip) continue
      out.push(lines[j])
      origin.push(j + 1)
    }
    if (skip) optedOut++
    else {
      checked++
      // a block boundary: keeps a block's last statement from running into the next block
      out.push(';')
      origin.push(j + 1)
    }
    i = j
  }
  if (!out.length) continue
  const name = `${relative(root, file).replace(/[^\w]+/g, '_')}.ts`
  // a module, even when a guide imports nothing
  writeFileSync(join(work, name), [...out, 'export {}', ''].join('\n'))
  maps.set(name, { file, origin })
}

// the package's public entry points, mapped to their source
const pkg = JSON.parse(readFileSync(join(root, 'ccip-sdk/package.json'), 'utf8'))
const paths = {}
for (const [sub, target] of Object.entries(pkg.exports)) {
  const types = typeof target === 'object' ? target.types : undefined
  if (!types?.startsWith('./dist/') || sub.includes('*')) continue
  const src = types.replace(/^\.\/dist\//, '../ccip-sdk/src/').replace(/\.d\.ts$/, '.ts')
  paths[`@chainlink/ccip-sdk${sub === '.' ? '' : sub.slice(1)}`] = [src]
}
writeFileSync(
  join(work, 'tsconfig.json'),
  JSON.stringify({
    extends: '../ccip-sdk/tsconfig.json',
    compilerOptions: {
      noEmit: true,
      declaration: false,
      declarationMap: false,
      sourceMap: false,
      paths,
    },
    include: ['*.ts'],
  }),
)

// the workspace's TypeScript, whatever its binary is called
const tsPkg = createRequire(import.meta.url).resolve('typescript/package.json')
const { bin } = JSON.parse(readFileSync(tsPkg, 'utf8'))
const tscBin = join(dirname(tsPkg), typeof bin === 'string' ? bin : Object.values(bin)[0])
const tsc = spawnSync(
  process.execPath,
  [tscBin, '-p', join(work, 'tsconfig.json'), '--pretty', 'false'],
  { cwd: work, encoding: 'utf8' },
)
const errors = []
for (const line of `${tsc.stdout}${tsc.stderr}`.split('\n')) {
  const m = /^(.+?)\((\d+),(\d+)\): (error .*)$/.exec(line)
  if (!m) {
    if (line.trim()) errors.push(line)
    continue
  }
  const map = maps.get(basename(m[1]))
  // errors in the SDK itself are reported where they are
  if (!map) errors.push(line)
  else errors.push(`${map.file}:${map.origin[Number(m[2]) - 1] ?? '?'}:${m[3]} ${m[4]}`)
}
rmSync(work, { recursive: true, force: true })

const summary = `check:guides: ${maps.size} guide(s), ${checked} block(s) typechecked, ${optedOut} opted out (no-check)`
if (tsc.status !== 0 || errors.length) {
  console.error(errors.join('\n'))
  console.error(`${summary}: ${errors.length} error(s)`)
  process.exit(1)
}
console.log(`${summary}: ok`)
