/** The lucky app package — the one node resolves the workspace install
 *  against: `apps/server/package.json` in the workspace, the staged
 *  `node_modules/lucky/package.json` in the packaged backend. Found from the
 *  process entry, not from the calling module: the packages live outside the
 *  app tree, so walking up from one of them reaches a package that is not the
 *  anchor. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Absolute path of the app package's package.json. */
export function appPackageJson(): string {
  let dir = dirname(process.argv[1] ?? process.cwd());
  for (let i = 0; i < 6; i++, dir = dirname(dir)) {
    try {
      if (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')).name === 'lucky') {
        return join(dir, 'package.json');
      }
    } catch {
      /* not a package dir — keep walking */
    }
  }
  throw new Error('lucky package.json not found above the process entry');
}

/** Absolute path of the app package directory. */
export function appDir(): string {
  return dirname(appPackageJson());
}
