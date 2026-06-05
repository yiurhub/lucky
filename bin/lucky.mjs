#!/usr/bin/env node
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
const __dirname = dirname(fileURLToPath(import.meta.url));
const main = join(__dirname, "..", "src", "index.ts");
const cwd = join(__dirname, "..");

const node = process.execPath;
const p = spawn(node, ["--import", "tsx", main, ...process.argv.slice(2)], { stdio: "inherit", cwd });

p.on("error", () => {
  console.error("Failed to start lucky. Make sure Node.js and tsx are installed.");
  process.exit(1);
});
p.on("exit", code => process.exit(code || 0));
