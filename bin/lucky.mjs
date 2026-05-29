#!/usr/bin/env node
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
const __dirname = dirname(fileURLToPath(import.meta.url));
const tsx = join(__dirname, "..", "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");
const main = join(__dirname, "..", "src", "index.ts");
const cwd = join(__dirname, "..");
const p = spawn(tsx, [main, ...process.argv.slice(2)], { stdio: "inherit", shell: true, cwd });
p.on("exit", code => process.exit(code || 0));
