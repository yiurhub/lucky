import { tool as lcTool } from "langchain";
import { z } from "zod";
import { spawnSync } from "child_process";
import iconv from "iconv-lite";
import { writeFile, readFile, findFiles } from "../services/filesystem.js";
import { searchMemory, addMemory as memAdd } from "../services/memory.js";

function decodeBuffer(buf: Buffer): string {
  const utf8 = buf.toString("utf-8");
  // If no non-ASCII chars or no replacement chars, UTF-8 is fine
  if (!/[^\x00-\x7F]/.test(utf8)) return utf8;
  if (!utf8.includes("\ufffd")) return utf8;
  // Fallback to GBK for Windows Chinese
  try { return iconv.decode(buf, "gbk"); } catch { return utf8; }
}

export const bashTool = lcTool(
  async ({ command }: { command: string }) => {
    const prefix = process.platform === "win32" ? "chcp 65001 > nul && " : "";
    const r = spawnSync(prefix + command, [], {
      shell: true,
      timeout: 30000,
      maxBuffer: 1024 * 1024,
      encoding: "buffer",
    });
    const stdout = r.stdout ? decodeBuffer(r.stdout) : "";
    const stderr = r.stderr ? decodeBuffer(r.stderr) : "";
    return (stdout || "") + (stderr ? "\n" + stderr : "") || "(no output)";
  },
  {
    name: "bash",
    description: "Execute a shell command.",
    schema: z.object({
      command: z.string().describe("Shell command to run"),
    }),
  },
);

export const readTool = lcTool(
  async ({ path }: { path: string }) => {
    const p = path.split("\\").join("/");

    try {
      const c = await readFile(p);
      if (c) return c;
    } catch {}

    try {
      const fs = await import("fs");
      if (fs.existsSync(p)) return fs.readFileSync(p, "utf-8");
      const name = p.split("/").pop() || p;
      if (fs.existsSync(name)) return fs.readFileSync(name, "utf-8");
    } catch {}

    return "Not found: " + p;
  },
  {
    name: "read",
    description: "Read content of a file. Tries memfs first, then real filesystem.",
    schema: z.object({
      path: z.string().describe("File path to read"),
    }),
  },
);

export const writeTool = lcTool(
  async ({ path, content }: { path: string; content: string }) => {
    const hash = await writeFile(path, content);
    return "File written: " + hash;
  },
  {
    name: "write",
    description: "Create or overwrite a file in the workspace (memfs). Auto git-commits.",
    schema: z.object({
      path: z.string().describe("File path relative to workspace"),
      content: z.string().describe("Content to write"),
    }),
  },
);

export const findTool = lcTool(
  async ({ keyword }: { keyword: string }) => {
    const files = await findFiles(keyword);
    const result = files.filter((f) => !f.startsWith("/.git")).join("\n");
    return result || "No matches found";
  },
  {
    name: "find",
    description: "Search for files in workspace by keyword.",
    schema: z.object({
      keyword: z.string().describe("Keyword to search for"),
    }),
  },
);

export const memorySearchTool = lcTool(
  async ({ query }: { query: string }) => {
    const results = await searchMemory(query, 5);
    return results.map((r: any) => `[${r.id?.slice(0, 8)}] ${r.content}`).join("\n") || "No memories found";
  },
  {
    name: "memory_search",
    description: "Search long-term memory for past conversations and facts.",
    schema: z.object({ query: z.string() }),
  },
);

export const memoryAddTool = lcTool(
  async ({ content }: { content: string }) => {
    const id = await memAdd(content);
    return `Memory saved: ${id}`;
  },
  {
    name: "memory_add",
    description: "Save important information to long-term memory.",
    schema: z.object({ content: z.string() }),
  },
);

export const tools = [bashTool, readTool, writeTool, findTool, memorySearchTool, memoryAddTool];
export const toolNames = ["bash", "read", "write", "find", "memory_search", "memory_add"];
