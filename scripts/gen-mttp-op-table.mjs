#!/usr/bin/env node
/**
 * Generates the EVM ↔ Solana multi-token pool operation table of the SDK docs from the managers'
 * TSDoc: each `EVMTokenManager` MTTP method's `@see {@link SolanaTokenManager.…}` tags name its
 * Solana counterparts, and each counterpart must link back (`@see {@link EVMTokenManager.…}`), so
 * the pairing lives next to the code and the table cannot drift from it.
 *
 * In scope: `EVMTokenManager` methods whose name holds `MultiTokenPool`, `PoolConfigManager` or
 * `PolicyStore`, and `SolanaTokenManager` methods whose name holds `PoolGroup` or `MultiTokenPool`
 * (deprecated aliases left out). A method with no counterpart is listed as family-only.
 *
 * Usage: `npm run docs:mttp-ops` writes the page; `npm run docs:mttp-ops -- --check` fails when the
 * page is out of date or a link is one-sided.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const ts = createRequire(join(root, 'package.json'))('typescript')
const OUT = join(root, 'ccip-api-ref/docs-sdk/guides/cct/reference/mttp-evm-solana-operations.mdx')
const FAMILIES = {
  evm: {
    file: 'ccip-sdk/src/cct/evm/index.ts',
    className: 'EVMTokenManager',
    scope: /MultiTokenPool|PoolConfigManager|PolicyStore/,
  },
  solana: {
    file: 'ccip-sdk/src/cct/solana/index.ts',
    className: 'SolanaTokenManager',
    scope: /PoolGroup|MultiTokenPool/,
  },
}
const UNSIGNED = /^generateUnsigned(.)/
const signedName = (name) => name.replace(UNSIGNED, (_, c) => c.toLowerCase())

/** The class's public methods: name, summary, `@see` targets (class, method), deprecation. */
function readMethods({ file, className }) {
  const path = join(root, file)
  const sf = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
  const methods = []
  ts.forEachChild(sf, (node) => {
    if (!ts.isClassDeclaration(node) || node.name?.text !== className) return
    for (const m of node.members) {
      if (!ts.isMethodDeclaration(m) || !m.name || !ts.isIdentifier(m.name)) continue
      if (m.modifiers?.some((x) => x.kind === ts.SyntaxKind.PrivateKeyword)) continue
      const doc = ts.getJSDocCommentsAndTags(m).findLast(ts.isJSDoc)
      const raw = doc?.getText(sf) ?? ''
      const see = [...raw.matchAll(/@see \{@link (\w+)\.(\w+)\}(?: \(([^)]*)\))?/g)].map(
        ([, cls, name, label]) => ({ cls, name, shapeDiffers: /shape differs/.test(label ?? '') }),
      )
      methods.push({
        name: m.name.text,
        summary: summaryOf(ts.getTextOfJSDocComment(doc?.comment) ?? ''),
        see,
        deprecated: /@deprecated/.test(raw),
      })
    }
  })
  return methods
}

/** The first sentence, MDX-safe: `{@link X.y}` as code, braces and angle brackets escaped. */
function summaryOf(text) {
  const flat = text.replace(/\s+/g, ' ').trim()
  const end = flat.search(/\.(\s|$)/)
  const sentence = end < 0 ? flat : flat.slice(0, end + 1)
  // a write's summary names how it is sent, then what it does: keep what it does (a `, which …`
  // clause first, since what it does may hold a colon itself)
  const sent = /^(?:Signs and (?:sends|submits)|Builds (?:the|an) unsigned)/
  const intent = sent.test(sentence)
    ? (sentence.match(/^[^:]*?, which (.+)$/) ?? sentence.match(/^[^:]*: (.+)$/))
    : null
  const what = intent ? `${intent[1][0].toUpperCase()}${intent[1].slice(1)}` : sentence
  return what
    .replace(/\{@link (?:\w+\.)?(\w+)\}/g, '`$1`')
    .split(/(`[^`]*`)/)
    .map((part, i) => (i % 2 ? part : part.replace(/[{}<>|]/g, (c) => `&#${c.charCodeAt(0)};`)))
    .join('')
}

const evm = readMethods(FAMILIES.evm)
const solana = readMethods(FAMILIES.solana)
const errors = []

/** Signed (or read) methods in scope, each with its unsigned form and its counterparts. */
function ops(methods, family, otherClass) {
  const byName = new Map(methods.map((m) => [m.name, m]))
  return methods
    .filter((m) => !UNSIGNED.test(m.name) && family.scope.test(m.name) && !m.deprecated)
    .map((m) => {
      const unsigned = byName.get(`generateUnsigned${m.name[0].toUpperCase()}${m.name.slice(1)}`)
      const links = [m, ...(unsigned ? [unsigned] : [])].flatMap((x) =>
        x.see.filter((s) => s.cls === otherClass).map((s) => signedName(s.name)),
      )
      const shapeDiffers = [m, ...(unsigned ? [unsigned] : [])].some((x) =>
        x.see.some((s) => s.cls === otherClass && s.shapeDiffers),
      )
      return { ...m, unsigned: !!unsigned, counterparts: [...new Set(links)], shapeDiffers }
    })
}

const evmOps = ops(evm, FAMILIES.evm, 'SolanaTokenManager')
const solOps = ops(solana, FAMILIES.solana, 'EVMTokenManager')
const solByName = new Map(solOps.map((o) => [o.name, o]))
const evmByName = new Map(evmOps.map((o) => [o.name, o]))

// every link resolves to an op in scope and is mirrored
for (const [ops_, others, otherName] of [
  [evmOps, solByName, 'SolanaTokenManager'],
  [solOps, evmByName, 'EVMTokenManager'],
])
  for (const op of ops_)
    for (const c of op.counterparts) {
      const other = others.get(c)
      if (!other) errors.push(`${op.name}: @see ${otherName}.${c} is not an MTTP method there`)
      else if (!other.counterparts.includes(op.name))
        errors.push(`${op.name} → ${c}: ${c} does not link back to ${op.name}`)
    }

const code = (names) => names.map((n) => `\`${n}\``).join(', ')
const form = (op) => (op.unsigned ? ' ✓' : '')
const rows = evmOps.map((op) => {
  const same = op.counterparts.includes(op.name) ? 'yes' : ''
  return `| ${code([op.name])}${form(op)} | ${op.counterparts.length ? `${code(op.counterparts)}${op.shapeDiffers ? ' (shape differs)' : ''}` : '—'} | ${same} | ${op.summary} |`
})
const solanaOnly = solOps
  .filter((o) => !o.counterparts.length)
  .map((op) => `| ${code([op.name])}${form(op)} | ${op.summary} |`)
const evmOnly = evmOps.filter((o) => !o.counterparts.length).length
const paired = evmOps.length - evmOnly
const sameName = evmOps.filter((o) => o.counterparts.includes(o.name)).length

const page = `---
id: mttp-evm-solana-operations
title: 'EVM and Solana operations'
description: 'Each multi-token pool operation of EVMTokenManager and its Solana pool-group counterpart.'
sidebar_label: EVM ↔ Solana operations
---

{/* Generated by scripts/gen-mttp-op-table.mjs from the managers' TSDoc @see tags: do not edit. Run npm run docs:mttp-ops. */}

# EVM and Solana operations

This table maps each multi-token pool operation of \`EVMTokenManager\` to its counterpart on \`SolanaTokenManager\`, where the same model is a [pool group](../mttp-solana-pool-groups). It is built from the \`@see\` links in each method's documentation.

- ✓ marks an operation that also has a \`generateUnsigned…\` form, which builds the transactions without signing them.
- A counterpart marked (shape differs) reaches the same intent by another mechanism, for example a pause flag where EVM stops a lane with its rate limit.
- A counterpart can differ in shape: the Solana program stores records per pool group and member, so some EVM operations map to one Solana operation with other parameters, or to several.
- An operation with no counterpart exists on one chain only. The second table lists the Solana-only ones.

${paired} of the ${evmOps.length} EVM operations have a Solana counterpart, and ${sameName} of them share their name.

## EVM operations and their Solana counterparts

| EVM (\`EVMTokenManager\`) | Solana (\`SolanaTokenManager\`) | Same name | What it does (EVM) |
| --- | --- | --- | --- |
${rows.join('\n')}

## Solana-only operations

| Solana (\`SolanaTokenManager\`) | What it does |
| --- | --- |
${solanaOnly.join('\n')}
`

if (errors.length) {
  console.error(
    `docs:mttp-ops: one-sided or broken @see links:\n${errors.map((e) => `  ${e}`).join('\n')}`,
  )
  process.exit(1)
}
if (process.argv.includes('--check')) {
  let current = ''
  try {
    current = readFileSync(OUT, 'utf8')
  } catch {
    // missing: out of date
  }
  if (current !== page) {
    console.error(`docs:mttp-ops: ${OUT} is out of date: run npm run docs:mttp-ops`)
    process.exit(1)
  }
  console.log('docs:mttp-ops: ok')
} else {
  writeFileSync(OUT, page)
  console.log(`docs:mttp-ops: wrote ${evmOps.length} EVM and ${solOps.length} Solana operations`)
}
