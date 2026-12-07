#!/usr/bin/env node
/**
 * Runtime import smoke against a real DSH host tree.
 *
 * The static `surface` check reads the host's package exports; this check goes
 * one step further and lets Node link the built plugin entries against the
 * host's own `@deepseek-ai/*` copies, which is exactly what failed when the
 * 0.2.3-alpha line dropped `normalizeApiKey` from `dsh-llm`.
 *
 * Usage: node scripts/compat/host-smoke.mjs --host <dir> [--entry <specifier>...]
 * <dir> is the host root or its `node_modules`; it must contain `@deepseek-ai`.
 * The built packages are copied into the host's `node_modules` for the run and
 * removed afterwards, so this must not be pointed at a profile in use.
 */

import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { rel, workspacePackages } from './lib.mjs'

const ENTRIES = {
  'dsh-llm-discovery': ['.', './engine', './loader-config', './vocabulary', './catalog/models-dev'],
  'dsh-llm-dynamic-provider': ['.'],
  // Host half only: `./client` is the browser bundle and is not imported in Node.
  'dsh-client-ui-settings-discovery': ['.'],
}

function usage(message) {
  if (message !== undefined) console.error(message)
  console.error('usage: node scripts/compat/host-smoke.mjs --host <dir> [--entry <specifier>...]')
  process.exit(2)
}

const args = process.argv.slice(2)
let host
const only = []
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index]
  if (arg === '--host') host = args[++index]
  else if (arg === '--entry') only.push(args[++index])
  else if (arg === '--help' || arg === '-h') usage()
  else usage('unknown option: ' + arg)
}
if (host === undefined) usage('--host is required')

const hostDir = resolve(host)
const modules = existsSync(join(hostDir, 'node_modules', '@deepseek-ai'))
  ? join(hostDir, 'node_modules')
  : (existsSync(join(hostDir, '@deepseek-ai')) ? hostDir : undefined)
if (modules === undefined) {
  console.error('host smoke: no @deepseek-ai packages under ' + hostDir + ' (pass the host root or its node_modules)')
  process.exit(2)
}

const byName = new Map(workspacePackages().map((pkg) => [pkg.name, pkg]))
const staged = []
const requireFromHost = createRequire(join(hostDir, 'package.json'))

try {
  for (const [name, subpaths] of Object.entries(ENTRIES)) {
    if (!only.some((entry) => entry === name || entry.startsWith(name + '/'))) {
      if (only.length > 0) continue
    }
    const pkg = byName.get(name)
    if (pkg === undefined) {
      console.error('host smoke: workspace package ' + name + ' is missing')
      process.exitCode = 1
      continue
    }
    const dest = join(modules, name)
    rmSync(dest, { recursive: true, force: true })
    mkdirSync(dest, { recursive: true })
    cpSync(join(pkg.dir, 'package.json'), join(dest, 'package.json'))
    cpSync(join(pkg.dir, 'lib'), join(dest, 'lib'), { recursive: true })
    staged.push(dest)

    for (const subpath of subpaths) {
      const specifier = subpath === '.' ? name : name + '/' + subpath.slice(2)
      if (only.length > 0 && subpath !== '.' && !only.includes(specifier)) continue
      try {
        const resolved = requireFromHost.resolve(specifier)
        await import(pathToFileURL(resolved).href)
        console.log('  ok   ' + specifier + '  (' + rel(resolved) + ')')
      } catch (error) {
        console.error('  FAIL ' + specifier + ': ' + (error instanceof Error ? error.message : String(error)))
        process.exitCode = 1
      }
    }
  }
} finally {
  for (const dest of staged) rmSync(dest, { recursive: true, force: true })
}

if (process.exitCode !== undefined && process.exitCode !== 0) {
  console.error('host smoke: failed against ' + hostDir)
} else {
  console.log('host smoke: OK against ' + hostDir)
}
