/**
 * Bump lucky's default dsh agent version and commit it. The workspace catalog's
 * `@deepseek-ai/dsh` entry is the single declaration; this rewrites it together
 * with every `@deepseek-ai/dsh*` catalog entry, literal manifest pin, and
 * matching `minimumReleaseAgeExclude` entry, then refreshes the lockfile.
 */

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { planDshAgentBump } from './dsh-agent-version.js'
import { capture, isEntry, pnpmCommand } from './process.js'

/** Bump the default dsh agent version (`--dry-run` only reports the plan). */
function main(): void {
  const { values, positionals } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
    },
    allowPositionals: true,
  })
  const request = positionals.at(0)
  if (request === undefined) throw new Error('usage: release:dsh-agent <x.y.z> [--dry-run]')

  const root = process.cwd()
  const plan = planDshAgentBump(root, request)
  console.log(`release dsh-agent: ${plan.from} -> ${plan.to}`)
  console.log(`  pnpm-workspace.yaml: ${String(plan.catalogEntries)} catalog entries, ${String(plan.minAgeEntries)} minimumReleaseAgeExclude entries`)
  console.log(`  manifests: ${String(plan.manifestPins)} literal pin(s) in ${String(plan.files.length - 1)} file(s)`)

  if (values['dry-run']) {
    console.log('release dsh-agent: dry run, nothing written')
    return
  }
  for (const file of plan.files) writeFileSync(join(root, file.path), file.content)
  const [pnpm, ...pnpmArgs] = pnpmCommand()
  capture(pnpm, [...pnpmArgs, 'install', '--lockfile-only'])
  capture('git', ['add', 'pnpm-lock.yaml', ...plan.files.map(file => file.path)])
  capture('git', ['commit', '-m', `release(dsh-agent): ${plan.to}`])
  console.log('release dsh-agent: committed with pnpm-lock.yaml refreshed')
}

if (isEntry(import.meta.url)) main()
