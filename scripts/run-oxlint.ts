/** The one place oxlint is invoked — `lint` and `lint:fix` both go through
 *  here, so CI formatting and the fix pass have a single home. dsh runs its
 *  linter the same way (`scripts/run-oxlint.ts`). */
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

// The package declares the binary but does not export it, so it is located
// from the manifest rather than resolved by specifier.
const bin = join(dirname(createRequire(import.meta.url).resolve('oxlint/package.json')), 'bin', 'oxlint')

/** Spawn oxlint with the given arguments; `CI` switches to the default
 *  reporter (the pretty one is for a terminal). */
function run(args: string[]): number {
  const result = spawnSync(process.execPath, [bin, ...args, ...(process.env.CI ? ['--format=default'] : [])], {
    stdio: 'inherit',
  })
  return result.status ?? 1
}

const args = process.argv.slice(2)
// Overlapping JS-plugin fixes can expose one more fixable diagnostic, so a
// --fix run always takes a second pass over the same targets.
if (args.includes('--fix')) {
  run(args)
  process.exit(run(args))
}
process.exit(run(args))
