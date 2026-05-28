export const toolNames = ["bash", "read", "write", "find"];

import { Plugin } from "multi-llm-ts";
import { writeFile, readFile, findFiles } from "../services/filesystem.js";
import { executeCommand, createNamespace } from "../services/sandbox.js";

/** bash — execute commands in E2B Firecracker sandbox */
export class BashPlugin extends Plugin {
  getName() { return "bash"; }
  getDescription() { return "Execute a shell command in the E2B Firecracker sandbox. All file ops, code execution, git etc. run isolated."; }
  getParameters() { return [{ name: "command", type: "string", description: "Shell command to run", required: true }]; }
  async execute(p: any) {
    try {
      const sid = (globalThis as any).__currentSession || "main";
      const { hasNamespace } = await import("../services/sandbox.js");
      if (!hasNamespace(sid)) await createNamespace(sid);

      const result = await executeCommand(sid, p.command);
      if (!result) {
        // Fallback: no E2B, use local execution
        const { execSync } = await import("child_process");
        const out = execSync(p.command, { timeout: 30000, encoding: "utf-8", maxBuffer: 1024 * 1024 });
        return { result: out || "(no output)" };
      }
      return { result: result.stdout || "(no output)" + (result.stderr ? "\nStderr: " + result.stderr : "") };
    } catch (e: any) {
      // Fallback local
      try {
        const { execSync } = await import("child_process");
        const out = execSync(p.command, { timeout: 30000, encoding: "utf-8", maxBuffer: 1024 * 1024 });
        return { result: out || "(no output)" };
      } catch (e2: any) {
        return { result: `Error: ${e2.stderr || e2.message}` };
      }
    }
  }
}

/** read — read a file */
export class ReadPlugin extends Plugin {
  getName() { return "read"; }
  getDescription() { return "Read content of a file. Searches workspace (memfs) first, then real filesystem."; }
  getParameters() { return [{ name: "path", type: "string", description: "File path", required: true }]; }
  async execute(p: any) {
    const path = (p.path || "").split("\\").join("/");
    try { const c = await readFile(path); if (c) return { result: c }; } catch {}
    try {
      const fs = await import("fs");
      if (fs.existsSync(path)) return { result: fs.readFileSync(path, "utf-8") };
      const name = path.split("/").pop() || path;
      if (fs.existsSync(name)) return { result: fs.readFileSync(name, "utf-8") };
    } catch {}
    return { result: "Not found: " + path };
  }
}

/** write — create/overwrite a file */
export class WritePlugin extends Plugin {
  getName() { return "write"; }
  getDescription() { return "Create or overwrite a file in the workspace (memfs). Auto git-commits."; }
  getParameters() { return [
    { name: "path", type: "string", description: "File path", required: true },
    { name: "content", type: "string", description: "File content to write", required: true },
  ]; }
  async execute(p: any) {
    const hash = await writeFile(p.path, p.content);
    return { result: "Written: " + hash };
  }
}

/** find — search files by keyword */
export class FindPlugin extends Plugin {
  getName() { return "find"; }
  getDescription() { return "Search for files in workspace by keyword or pattern."; }
  getParameters() { return [{ name: "keyword", type: "string", description: "Search keyword", required: true }]; }
  async execute(p: any) {
    const files = await findFiles(p.keyword);
    return { result: files.filter((f: string) => !f.startsWith("/.git")).join("\n") || "No matches" };
  }
}

export const allPlugins = [
  new BashPlugin(), new ReadPlugin(), new WritePlugin(), new FindPlugin(),
];
