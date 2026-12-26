/** The lucky app package — the one node resolves the workspace install
 *  against: `apps/cli/package.json` in the workspace, the staged
 *  `node_modules/lucky/package.json` in the packaged backend. Found from the
 *  process entry (`apps/cli/src/bin.ts` or its `lib/bin.js` build), not from
 *  the calling module: the packages live outside the app tree, so walking up
 *  from one of them reaches a package that is not the anchor. */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Absolute path of the app package's package.json. */
export function appPackageJson(): string {
  let dir = dirname(process.argv[1] ?? process.cwd())
  for (let i = 0; i < 6; i++, dir = dirname(dir)) {
    try {
      if ((JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as { name?: unknown }).name === 'lucky') {
        return join(dir, 'package.json')
      }
    } catch {
      /* not a package dir — keep walking */
    }
  }
  throw new Error('lucky package.json not found above the process entry')
}

/** The deployment asset at `relative` above the app package — walked, because
 *  its depth differs between the workspace and the packaged backend. */
export function appAsset(relative: string): string | undefined {
  let dir = dirname(appPackageJson())
  for (let i = 0; i < 4; i++, dir = dirname(dir)) {
    const path = join(dir, relative)
    if (existsSync(path)) return path
  }
  return undefined
}
