#!/usr/bin/env node
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
const __dirname = dirname(fileURLToPath(import.meta.url));
const main = join(__dirname, "..", "src", "index.ts");
const cwd = join(__dirname, "..");

// PowerShell/cmd often report `process.stdout.isTTY === undefined`
// even when the console renders VT, so the boot-animation gate in
// `src/utils/logger.ts` (`isInteractive()`) would skip the spinner
// stream and the user would see a blank trail. Default
// LUCKY_ANIM=1 for dev invocations so `lucky` and `lucky serve`
// always play the animation when the parent is interactive; CI /
// log capture should set `LUCKY_ANIM=0` explicitly to suppress it.
const childEnv = { ...process.env };
if (!("LUCKY_ANIM" in childEnv)) childEnv.LUCKY_ANIM = "1";

const node = process.execPath;
const p = spawn(node, ["--import", "tsx", main, ...process.argv.slice(2)], { stdio: "inherit", cwd, env: childEnv });

p.on("error", () => {
  console.error("Failed to start lucky. Make sure Node.js and tsx are installed.");
  process.exit(1);
});
p.on("exit", code => process.exit(code || 0));
