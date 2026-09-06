#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const __dirname = dirname(fileURLToPath(import.meta.url));
const appDir = join(__dirname, '..', 'apps', 'server');
const main = join(appDir, 'src', 'index.ts');

const childEnv = { ...process.env };
if (!('LUCKY_ANIM' in childEnv)) childEnv.LUCKY_ANIM = '1';

const p = spawn(process.execPath, ['--import', 'tsx', main, ...process.argv.slice(2)], {
  stdio: 'inherit',
  cwd: appDir,
  env: childEnv,
});

p.on('error', () => {
  console.error('Failed to start lucky. Make sure Node.js and tsx are installed.');
  process.exit(1);
});
p.on('exit', (code) => process.exit(code || 0));
