#!/usr/bin/env node
// Inspects a built app and fails if it contains anything that shouldn't ship: API keys,
// tokens, private keys, synced data, settings, databases, or files outside the allowlist.
//
//   node scripts/check-package.mjs dist
//
// Looks inside every app.asar (and app.asar.unpacked) under the given folder, which covers
// macOS .app bundles and the Linux dir build. Exits 1 on any finding.
import asar from '@electron/asar'
import { readdirSync, readFileSync, statSync, existsSync } from 'fs'
import { join, relative, basename, extname } from 'path'

const root = process.argv[2]
if (!root || !existsSync(root)) {
  console.error('usage: node scripts/check-package.mjs <dist folder or app>')
  process.exit(2)
}

// Everything the app needs at runtime. Anything else at the top of the archive is a leak.
const ALLOWED_TOP_LEVEL = new Set(['out', 'node_modules', 'package.json', 'resources'])

// File names that hold user data or secrets (the app's own data files, keys, env files).
const FORBIDDEN_NAMES = [
  /^\.env(\..*)?$/i,
  /^secrets\.json$/i,
  /^db-key\.json$/i,
  /^settings\.json$/i,
  /^metrics\.json$/i,
  /^people\.json$/i,
  /\.(db|sqlite|sqlite3|db-wal|db-shm)$/i,
  /\.(pem|key|p12|pfx|keystore|mobileprovision)$/i,
  /^id_(rsa|ed25519|ecdsa)$/i,
  /^\.npmrc$/i,
  /^\.netrc$/i,
  /\.csv$/i
]
// Folders from the repo that must never be packaged.
const FORBIDDEN_DIRS =
  /(^|\/)(\.git|test|tests|fixtures|dx-queries|scripts|\.github|\.claude|src)(\/|$)/

// Secret formats. The DX/BambooHR keys have no documented prefix, so they're caught by the
// file-name checks above (they only ever live in secrets.json in the user-data folder) and
// by the generic patterns below.
const SECRET_PATTERNS = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['GitHub token', /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{40,}/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['Anthropic/OpenAI key', /\bsk-(ant-)?[A-Za-z0-9_-]{32,}/],
  ['hard-coded bearer token', /Bearer [A-Za-z0-9._-]{24,}/],
  ['hard-coded basic auth', /Basic [A-Za-z0-9+/]{24,}={0,2}/],
  // Values used by this repo's tests; finding one means test data got packaged.
  ['test credential', /\b(dx-secret|bamboo-secret|feed-secret|dora-secret)\b/]
]
// Our compiled code may only mention example email addresses (sample data).
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const ALLOWED_EMAIL_DOMAINS = /@(example\.com|anthropic\.com)$/i

const TEXT_EXT = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.html',
  '.css',
  '.yml',
  '.yaml',
  '.txt',
  '.md',
  '.map',
  '.ts',
  '.plist',
  ''
])
const MAX_SCAN_BYTES = 20 * 1024 * 1024

const findings = []
let filesChecked = 0

function checkName(path) {
  const name = basename(path)
  for (const re of FORBIDDEN_NAMES) {
    // Packages legitimately ship files like package-lock settings; only flag our own names
    // outside node_modules, and key/db/env files anywhere.
    if (re.test(name)) {
      const inDeps = path.includes('node_modules/')
      const alwaysBad =
        /\.(env|db|sqlite|sqlite3|pem|key|p12|pfx)|^\.env|^secrets|^db-key|^id_/i.test(name)
      if (!inDeps || alwaysBad) findings.push(`forbidden file: ${path}`)
    }
  }
  if (!path.includes('node_modules/') && FORBIDDEN_DIRS.test(path)) {
    findings.push(`file from a folder that must not ship: ${path}`)
  }
}

function checkContent(path, buffer) {
  if (!TEXT_EXT.has(extname(path).toLowerCase()) || buffer.length > MAX_SCAN_BYTES) return
  const text = buffer.toString('utf8')
  for (const [label, re] of SECRET_PATTERNS) {
    const m = text.match(re)
    if (m) findings.push(`${label} in ${path}: ${m[0].slice(0, 12)}…`)
  }
  if (/^out\//.test(path)) {
    for (const email of new Set(text.match(EMAIL) ?? [])) {
      if (!ALLOWED_EMAIL_DOMAINS.test(email)) findings.push(`email address in ${path}: ${email}`)
    }
  }
}

function walk(dir, fn) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, fn)
    else fn(full)
  }
}

function findAsars(dir) {
  const result = []
  walk(dir, (f) => {
    if (basename(f) === 'app.asar') result.push(f)
  })
  return result
}

const asars = statSync(root).isFile() ? [root] : findAsars(root)
if (asars.length === 0) {
  console.error(`No app.asar found under ${root}. Build the app first.`)
  process.exit(2)
}

for (const archive of asars) {
  const resources = join(archive, '..')
  console.log(`Checking ${relative(process.cwd(), resources) || resources}`)
  const unpackedDir = `${archive}.unpacked`

  for (const raw of asar.listPackage(archive, { isPack: false })) {
    const path = raw.replace(/^[\\/]/, '').replace(/\\/g, '/')
    const info = asar.statFile(archive, path, false)
    if ('files' in info) continue
    filesChecked++
    const top = path.split('/')[0]
    if (!ALLOWED_TOP_LEVEL.has(top)) findings.push(`unexpected file in the app: ${path}`)
    checkName(path)
    const buffer = info.unpacked
      ? readFileSync(join(unpackedDir, path))
      : asar.extractFile(archive, path)
    checkContent(path, buffer)
  }

  // Files next to app.asar (e.g. app-update.yml) and any unpacked extras.
  for (const entry of readdirSync(resources)) {
    const full = join(resources, entry)
    if (entry === 'app.asar' || entry === 'app.asar.unpacked' || statSync(full).isDirectory()) {
      continue
    }
    filesChecked++
    checkName(`Resources/${entry}`)
    checkContent(`Resources/${entry}`, readFileSync(full))
  }
}

if (findings.length) {
  console.error(`\n✗ Package check FAILED (${findings.length} finding(s)):`)
  for (const f of findings) console.error(`  - ${f}`)
  process.exit(1)
}
console.log(
  `✓ Package check passed: ${filesChecked} files in ${asars.length} app(s), no keys, tokens, user data or unexpected files.`
)
