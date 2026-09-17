/** Package the Desktop app — the invocation and its environment live in a
 *  script, not a shell one-liner (dsh desktop's `package-target` role), so the
 *  binary mirror and the OS trust store apply the same way from cmd, bash and
 *  pwsh: a `set X=Y&&` prefix in a package script reaches nothing when pnpm
 *  runs the script through a POSIX shell. */

import { spawn } from 'node:child_process';
import { DESKTOP_APP_ROOT } from './build-paths.mjs';

const [platform = 'win', ...flags] = process.argv.slice(2);
const pnpmEntry = process.env.npm_execpath;
if (!pnpmEntry) throw new Error('invoke this script through a pnpm package command');

const args = [
  'exec',
  'electron-builder',
  '--config',
  'electron-builder.config.mjs',
  `--${platform}`,
  '--publish',
  'never',
  ...(flags.includes('--dir') ? ['--dir'] : []),
];

// pnpm installs either as a JS entry (`npm_execpath` = pnpm.cjs) or, on
// Windows, as a standalone exe — node can only run the first, so the exe is
// spawned directly.
const runsOnNode = /\.(?:c|m)?js$/.test(pnpmEntry);
const child = spawn(runsOnNode ? process.execPath : pnpmEntry, runsOnNode ? [pnpmEntry, ...args] : args, {
  cwd: DESKTOP_APP_ROOT,
  env: {
    ...process.env,
    // electron-builder's own helpers (winCodeSign, nsis) and the Electron dist
    // come from the domestic mirror; the system CA covers the corporate TLS
    // path these downloads otherwise time out on.
    ELECTRON_BUILDER_BINARIES_MIRROR: 'https://npmmirror.com/mirrors/electron-builder-binaries/',
    NODE_OPTIONS: '--use-system-ca',
  },
  stdio: 'inherit',
});
child.once('close', (code) => {
  process.exitCode = code ?? 1;
});
child.once('error', (error) => {
  throw error;
});
