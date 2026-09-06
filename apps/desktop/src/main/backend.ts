import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { app } from 'electron';
import log from './log.js';

let child: ChildProcess | undefined;

/** In packaged builds the backend ships as an extraResource and runs on this
 *  Electron binary in Node mode (ELECTRON_RUN_AS_NODE). Dev runs `pnpm serve`
 *  separately. LUCKY_BACKEND_URL points the app at an external backend and
 *  skips the bundled one. */
export function startBundledBackend(): void {
  if (!app.isPackaged || process.env.LUCKY_BACKEND_URL) return;
  const backendDir = join(process.resourcesPath, 'backend');
  child = spawn(process.execPath, [join(backendDir, 'dist', 'index.js'), 'serve'], {
    cwd: backendDir,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'ignore',
  });
  child.on('error', (e) => log.warn(`bundled backend failed to start: ${String(e)}`));
  log.info(`bundled backend spawned pid=${child.pid}`);
}

export function stopBundledBackend(): void {
  child?.kill();
  child = undefined;
}
