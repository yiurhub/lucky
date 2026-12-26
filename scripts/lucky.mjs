#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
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

/** pnpm 的 Node 入口。直接跑 JS 而不是 pnpm.cmd：cmd.exe 里的批处理在 Ctrl+C
 *  时会追问 "Terminate batch job (Y/N)?"，整条进程链都是批处理时就会连问几次。
 *  corepack / npm 全局安装各有一个候选。 */
function pnpmEntry() {
  const exec = process.env.npm_execpath;
  if (exec && /\.(?:c|m)?js$/.test(exec) && existsSync(exec)) return exec;
  const nodeDir = dirname(process.execPath);
  return [
    join(nodeDir, 'node_modules', 'corepack', 'dist', 'pnpm.js'),
    join(nodeDir, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'),
  ].find((candidate) => existsSync(candidate));
}

if (command === 'desktop') {
  // 直接跑 apps/desktop 的 dev launcher（node + tsx），不经 pnpm 脚本：运行期
  // 进程链里没有 .cmd 批处理，Ctrl+C 就是干净的退出，不再弹 "Terminate batch
  // job". dev.ts 自己的 shell 构建仍通过 pnpm 的 JS 入口执行。
  const entry = pnpmEntry();
  const env = entry ? { ...process.env, npm_execpath: entry } : process.env;
  const p = entry
    ? spawn(process.execPath, ['--import', 'tsx', join(rootDir, 'apps/desktop', 'scripts', 'dev.ts'), ...restArgs], {
      stdio: 'inherit',
      cwd: rootDir,
      env,
    })
    // 找不到 pnpm 的 JS 入口时退回带 shell 的旧路径（会出现批处理提示）。
    : spawn(['pnpm', '--filter', 'lucky-live2d', 'dev', ...restArgs].map(quoteArg).join(' '), {
      stdio: 'inherit',
      cwd: rootDir,
      env,
      shell: true,
    });
  p.on('error', (err) => {
    console.error('Failed to start desktop:', err);
    process.exit(1);
  });
  p.on('exit', (code) => process.exit(code || 0));
} else {
  // The workspace bin runs the server package's entry through tsx — the same
  // entry `bin.lucky` points at once built (`apps/server/dist/index.js`), so
  // the launcher grammar and the service surfaces are the package's own.
  // 连续 MAX_RESPAWNS 次都没能活下来才放弃。
  const appDir = join(rootDir, 'apps', 'server');
  const main = join(appDir, 'src', 'index.ts');
  const childEnv = { ...process.env };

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
