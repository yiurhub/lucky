#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');

const args = process.argv.slice(2);
const command = args[0];
const restArgs = args.slice(1);

if (command === 'desktop') {
  // 使用 shell: true 确保在 Windows 上能找到 pnpm.cmd / pnpm.ps1
  const p = spawn('pnpm', ['--filter', 'lucky-live2d', 'dev', ...restArgs], {
    stdio: 'inherit',
    cwd: rootDir,
    env: process.env,
    shell: true,
  });
  p.on('error', (err) => {
    console.error('Failed to start desktop:', err);
    process.exit(1);
  });
  p.on('exit', (code) => process.exit(code || 0));
} else {
  // server 子进程崩溃重拉：连续 MAX_RESPAWNS 次都没能活下来才放弃。
  const appDir = join(rootDir, 'apps', 'server');
  const main = join(appDir, 'src', 'index.ts');

  const childEnv = { ...process.env };
  if (!('LUCKY_ANIM' in childEnv)) childEnv.LUCKY_ANIM = '1';

  const MAX_RESPAWNS = 5;
  let respawns = 0;
  let stopping = false;
  let child;

  const stop = (code) => {
    stopping = true;
    child?.kill();
    process.exit(code ?? 0);
  };
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));

  const run = () => {
    const p = spawn(process.execPath, ['--import', 'tsx', main, ...args], {
      stdio: 'inherit',
      cwd: appDir,
      env: childEnv,
    });
    child = p;
    p.on('error', () => {
      console.error('Failed to start lucky. Make sure Node.js and tsx are installed.');
      process.exit(1);
    });
    // 活过这段时间就算稳住了，下一次崩溃从新的预算开始。
    const stable = setTimeout(() => {
      respawns = 0;
    }, 30_000);
    p.on('exit', (code) => {
      clearTimeout(stable);
      if (stopping) process.exit(code || 0);
      if (respawns >= MAX_RESPAWNS) {
        console.error(`lucky: server exited ${respawns} times without staying up — giving up`);
        process.exit(code || 1);
      }
      const delay = 1000 * 2 ** respawns;
      respawns += 1;
      console.error(`lucky: server exited (code ${code}) — restarting in ${delay}ms (${respawns}/${MAX_RESPAWNS})`);
      setTimeout(run, delay);
    });
  };
  run();
}
