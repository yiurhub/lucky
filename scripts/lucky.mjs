#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');

const args = process.argv.slice(2);
const command = args[0];
const restArgs = args.slice(1);

/** 一个参数在 shell 眼里的写法：纯安全字符原样，其余用双引号包起来并把内层双引号翻倍
 *  （cmd.exe 的规则）。 */
const quoteArg = (arg) => (/^[\w@./:=-]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`);

if (command === 'desktop') {
  // Windows 上要找得到 pnpm.cmd 就得带 shell，因此命令拼成一整条字符串（每个参数单独转义）：
  // spawn 的 shell + args 数组会把参数原样拼接、既不转义也触发 DEP0190。
  const line = ['pnpm', '--filter', 'lucky-live2d', 'dev', ...restArgs].map(quoteArg).join(' ');
  const p = spawn(line, {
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
      // A clean exit is the command finishing (the dsh command head runs one
      // verb and returns, e.g. `lucky plugin … list`), not a crash to respawn.
      if (stopping || code === 0) process.exit(code || 0);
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
