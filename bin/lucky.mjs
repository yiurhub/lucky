#!/usr/bin/env node
import { spawn } from "node:child_process";
import { copyFile, mkdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const __dirname = dirname(fileURLToPath(import.meta.url));
const main = join(__dirname, "..", "src", "index.ts");
const cwd = join(__dirname, "..");

// PowerShell/cmd often report `process.stdout.isTTY === undefined` even when
// the console renders VT, so the boot-animation gate in `src/utils/logger.ts`
// (`isInteractive()`) would skip the spinner stream and the user would see a
// blank trail. Default LUCKY_ANIM=1 for dev invocations so `lucky` and
// `lucky serve` always play the animation when the parent is interactive; CI
// / log capture should set `LUCKY_ANIM=0` explicitly to suppress it.
const childEnv = { ...process.env };
if (!("LUCKY_ANIM" in childEnv)) childEnv.LUCKY_ANIM = "1";

// Rebuild bin/Lucky.exe from the running node when it's missing or stale
// (system node upgraded, or favicon.ico changed). mtime-guarded → a no-op in
// steady state, ~0.8s on a real rebuild. Idempotent. `rcedit` is a devDep.
const favicon = join(__dirname, "..", "public", "favicon.ico");
const luckyExe = join(__dirname, "Lucky.exe");
async function ensureBranded() {
  if (!existsSync(favicon)) return;
  const [destM, srcM, iconM] = await Promise.all([
    stat(luckyExe).then((s) => s.mtimeMs).catch(() => 0),
    stat(process.execPath).then((s) => s.mtimeMs).catch(() => 0),
    stat(favicon).then((s) => s.mtimeMs).catch(() => 0),
  ]);
  if (destM && destM >= srcM && destM >= iconM) return;
  process.stdout.write("branding Lucky.exe…\n");
  await mkdir(__dirname, { recursive: true });
  await copyFile(process.execPath, luckyExe);
  const { rcedit } = await import("rcedit");
  await rcedit(luckyExe, {
    icon: favicon,
    "version-string": {
      FileDescription: "Lucky",
      ProductName: "Lucky",
      OriginalFilename: "Lucky.exe",
    },
  });
  process.stdout.write("branded Lucky.exe ✓\n");
}
try { await ensureBranded(); } catch (e) { console.error(`brand skipped: ${e.message}`); }

// Prefer the branded node copy (bin/Lucky.exe) so the backend process shows
// as "Lucky" + the app icon in Task Manager instead of bare `node`; fall
// back to the system node when the copy is absent.
const node = existsSync(luckyExe) ? luckyExe : process.execPath;
const p = spawn(node, ["--import", "tsx", main, ...process.argv.slice(2)], { stdio: "inherit", cwd, env: childEnv });

p.on("error", () => {
  console.error("Failed to start lucky. Make sure Node.js and tsx are installed.");
  process.exit(1);
});
p.on("exit", code => process.exit(code || 0));
