#!/usr/bin/env node
// Delegate to bun (required by neo-memory for bun:sqlite).
// If bun is not installed, install it: https://bun.sh
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
const __dirname = dirname(fileURLToPath(import.meta.url));
const main = join(__dirname, "..", "src", "index.ts");
const cwd = join(__dirname, "..");

const bun = process.platform === "win32" ? "bun.cmd" : "bun";
const p = spawn(bun, [main, ...process.argv.slice(2)], { stdio: "inherit", shell: true, cwd });

p.on("error", () => {
  console.error("❌ bun is required to run lucky. Install it from https://bun.sh");
  process.exit(1);
});
p.on("exit", code => process.exit(code || 0));
