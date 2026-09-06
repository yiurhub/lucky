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
  // 后端原有逻辑（保持不变）
  const appDir = join(rootDir, 'apps', 'server');
  const main = join(appDir, 'src', 'index.ts');

  const childEnv = { ...process.env };
  if (!('LUCKY_ANIM' in childEnv)) childEnv.LUCKY_ANIM = '1';

  const p = spawn(process.execPath, ['--import', 'tsx', main, ...args], {
    stdio: 'inherit',
    cwd: appDir,
    env: childEnv,
  });

  p.on('error', () => {
    console.error('Failed to start lucky. Make sure Node.js and tsx are installed.');
    process.exit(1);
  });
  p.on('exit', (code) => process.exit(code || 0));
}
