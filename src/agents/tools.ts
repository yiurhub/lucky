import { tool as lcTool } from "langchain";
import { z } from "zod";
import { spawnSync } from "child_process";
import iconv from "iconv-lite";
import { writeFile, readFile, findFiles, exists } from "@/services/filesystem.js";
import { searchMemory, addMemory as memAdd } from "@/services/memory.js";

function decodeBuffer(buf: Buffer): string {
  const utf8 = buf.toString("utf-8");
  if (!/[^\x00-\x7F]/.test(utf8)) return utf8;
  if (!utf8.includes("\ufffd")) return utf8;
  try { return iconv.decode(buf, "gbk"); } catch { return utf8; }
}

export const bashTool = lcTool(
  async ({ command }: { command: string }) => {
    const prefix = process.platform === "win32" ? "chcp 65001 > nul && " : "";
    const r = spawnSync(prefix + command, [], {
      shell: true, timeout: 30000, maxBuffer: 1024 * 1024, encoding: "buffer",
    });
    const stdout = r.stdout ? decodeBuffer(r.stdout) : "";
    const stderr = r.stderr ? decodeBuffer(r.stderr) : "";
    return (stdout || "") + (stderr ? "\n" + stderr : "") || "(no output)";
  },
  { name: "bash", description: "Execute a shell command.", schema: z.object({ command: z.string() }) },
);

export const readTool = lcTool(
  async ({ path }: { path: string }) => {
    try { return await readFile(path); } catch { return "Not found: " + path; }
  },
  { name: "read", description: "Read a file.", schema: z.object({ path: z.string() }) },
);

export const writeTool = lcTool(
  async ({ path, content }: { path: string; content: string }) => {
    const oldContent = exists(path) ? await readFile(path) : "";
    const hash = await writeFile(path, content);
    const lines: string[] = [`Written: ${hash.slice(0, 7)}`];
    if (oldContent) {
      const oldLines = oldContent.split("\n");
      const newLines = content.split("\n");
      const max = Math.max(oldLines.length, newLines.length);
      for (let i = 0; i < max; i++) {
        if (oldLines[i] === newLines[i]) continue;
        if (i < oldLines.length && i >= newLines.length) lines.push(`- ${oldLines[i]}`);
        else if (i >= oldLines.length && i < newLines.length) lines.push(`+ ${newLines[i]}`);
        else { lines.push(`- ${oldLines[i]}`); lines.push(`+ ${newLines[i]}`); }
      }
    } else {
      lines.push(`+ ${content.split("\n").length} lines`);
    }
    return lines.join("\n");
  },
  { name: "write", description: "Write a file in workspace.", schema: z.object({ path: z.string(), content: z.string() }) },
);

export const findTool = lcTool(
  async ({ keyword }: { keyword: string }) => {
    const files = await findFiles(keyword);
    return files.filter((f: string) => !f.startsWith("/.git")).join("\n") || "No matches";
  },
  { name: "find", description: "Search files by keyword.", schema: z.object({ keyword: z.string() }) },
);

export const memorySearchTool = lcTool(
  async ({ query }: { query: string }) => {
    const results = await searchMemory(query, 5);
    return results.map((r: any) => `[${String(r.id).slice(0, 8)}] ${r.content}`).join("\n") || "No memories";
  },
  { name: "memory_search", description: "Search long-term memory.", schema: z.object({ query: z.string() }) },
);

export const memoryAddTool = lcTool(
  async ({ content }: { content: string }) => {
    return "Memory saved: " + (await memAdd(content));
  },
  { name: "memory_add", description: "Save to long-term memory.", schema: z.object({ content: z.string() }) },
);

// Skill tools — on-demand loading via agent-skills framework
export const tools = [bashTool, readTool, writeTool, findTool, memorySearchTool, memoryAddTool];
export const toolNames = ["bash", "read", "write", "find", "memory_search", "memory_add"];
