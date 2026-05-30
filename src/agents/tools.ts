import { tool as lcTool } from "langchain";
import { z } from "zod";
import { spawnSync } from "child_process";
import iconv from "iconv-lite";
import { writeFile, readFile, findFiles, exists, getFileSize } from "@/services/filesystem.js";
import { searchMemory, addMemory as memAdd } from "@/services/memory.js";
import type { ReadLinesResult } from "@/services/filesystem.js";

function decodeBuffer(buf: Buffer): string {
  const utf8 = buf.toString("utf-8");
  if (!/[^\x00-\x7F]/.test(utf8)) return utf8;
  if (!utf8.includes("\ufffd")) return utf8;
  try { return iconv.decode(buf, "gbk"); } catch { return utf8; }
}

export const bashTool = lcTool(
  async ({ command }: { command: string }) => {
    const prefix = process.platform === "win32" ? "chcp 65001 > nul && " : "";
    const r = spawnSync(prefix + command, [], { shell: true, timeout: 30000, maxBuffer: 1024 * 1024, encoding: "buffer" });
    const stdout = r.stdout ? decodeBuffer(r.stdout) : "";
    const stderr = r.stderr ? decodeBuffer(r.stderr) : "";
    return (stdout || "") + (stderr ? "\n" + stderr : "") || "(no output)";
  },
  { name: "bash", description: "Execute a shell command.", schema: z.object({ command: z.string() }) },
);

// --- unified read tool: full / byte-range / line-range / size ---
const readSchema = z.object({
  path: z.string().describe("File path"),
  start: z.number().optional().describe("Byte offset start (with end)"),
  end: z.number().optional().describe("Byte offset end (exclusive, with start)"),
  startLine: z.number().optional().describe("Line index (0-based, with lines)"),
  lines: z.number().optional().describe("Max lines to read (with startLine)"),
  size: z.boolean().optional().describe("Return file size only"),
});

export const readTool = lcTool(
  async (args: z.infer<typeof readSchema>, config?: any) => {
    const sid = config?.configurable?.sessionId || "main";
    if (args.size) return `${getFileSize(args.path, sid)} bytes`;

    // line mode
    if (args.startLine !== undefined) {
      const r = readFile(args.path, sid, { startLine: args.startLine, lines: args.lines }) as ReadLinesResult;
      const out = r.lines.map((l, i) => `${(args.startLine ?? 0) + i}: ${l}`).join("\n");
      return `${out || "(empty)"}\n--- ${r.lines.length}/${r.totalLines} lines${r.hasMore ? " (more available)" : ""}`;
    }
    // byte-range mode
    if (args.start !== undefined && args.end !== undefined) {
      return readFile(args.path, sid, { start: args.start, end: args.end }) as string || "(empty)";
    }
    // full read
    try { return readFile(args.path, sid) as string; } catch { return "Not found: " + args.path; }
  },
  { name: "read", description: "Read a file (full, byte-range [start,end), lines [startLine+lines], or size-only).", schema: readSchema },
);

// --- unified write tool: full / offset / append ---
const writeSchema = z.object({
  path: z.string().describe("File path"),
  content: z.string().describe("Content to write"),
  offset: z.number().optional().describe("Byte offset for partial write"),
  append: z.boolean().optional().describe("Append to end of file"),
  noGit: z.boolean().optional().describe("Skip git commit"),
});

export const writeTool = lcTool(
  async (args: z.infer<typeof writeSchema>, config?: any) => {
    const sid = config?.configurable?.sessionId || "main";
    const opts: any = {};
    if (args.offset !== undefined) opts.offset = args.offset;
    if (args.append) opts.append = true;
    if (args.noGit) opts.noGit = true;

    if (Object.keys(opts).length === 0) {
      // Full overwrite: show diff
      const oldContent = exists(args.path, sid) ? readFile(args.path, sid) as string : "";
      const hash = await writeFile(args.path, args.content, sid);
      const o: string[] = [`Written: ${hash.slice(0, 7)}`];
      if (oldContent) {
        const ol = oldContent.split("\n"), nl = args.content.split("\n");
        for (let i = 0; i < Math.max(ol.length, nl.length); i++) {
          if (ol[i] === nl[i]) continue;
          if (i < ol.length && i >= nl.length) o.push(`- ${ol[i]}`);
          else if (i >= ol.length) o.push(`+ ${nl[i]}`);
          else { o.push(`- ${ol[i]}`); o.push(`+ ${nl[i]}`); }
        }
      } else { o.push(`+ ${args.content.split("\n").length} lines`); }
      return o.join("\n");
    }
    return await writeFile(args.path, args.content, sid, opts);
  },
  { name: "write", description: "Write file (full, offset-based, or append).", schema: writeSchema },
);

export const findTool = lcTool(
  async ({ keyword }: { keyword: string }, config?: any) => {
    const sid = config?.configurable?.sessionId || "main";
    const files = await findFiles(keyword, sid);
    return files.filter((f: string) => !f.startsWith("/.git")).join("\n") || "No matches";
  },
  { name: "find", description: "Search files by keyword.", schema: z.object({ keyword: z.string() }) },
);

export const memorySearchTool = lcTool(
  async ({ query }: { query: string }, config?: any) => {
    const sid = config?.configurable?.sessionId || "main";
    const results = await searchMemory(sid, query, 5);
    return results.map((r: any) => `[${String(r.id).slice(0, 8)}] ${r.content}`).join("\n") || "No memories";
  },
  { name: "memory_search", description: "Search long-term memory (scoped to current session).", schema: z.object({ query: z.string() }) },
);

export const memoryAddTool = lcTool(
  async ({ content }: { content: string }, config?: any) => {
    const sid = config?.configurable?.sessionId || "main";
    return "Memory saved: " + (await memAdd(sid, content));
  },
  { name: "memory_add", description: "Save to long-term memory (scoped to current session).", schema: z.object({ content: z.string() }) },
);

// --- cron tools ---
export const cronAddTool = lcTool(
  async ({ name, cron, task, runOnce }: { name: string; cron: string; task: string; runOnce?: boolean }, config?: any) => {
    const sid = config?.configurable?.sessionId || "main";
    const { addCronJob } = await import("@/services/cron.js");
    const id = await addCronJob(name, cron, task, sid, runOnce);
    return `Cron job created: ${id}` + (runOnce ? " (one-shot)" : "");
  },
  { name: "cron_add", description: "Add a cron job with a cron expression like '0 9 * * *'.", schema: z.object({ name: z.string(), cron: z.string().describe("cron expression, e.g. 0 9 * * *"), task: z.string().describe("prompt for the agent to execute"), runOnce: z.boolean().optional().describe("delete after first execution") }) },
);

export const cronListTool = lcTool(
  async () => {
    const { listCronJobs } = await import("@/services/cron.js");
    const jobs = await listCronJobs();
    if (!jobs.length) return "No cron jobs.";
    return jobs.map(j => `[${j.id}] ${j.name} | ${j.cron} | ${j.enabled ? 'on' : 'off'} | session=${j.sessionId}${j.runOnce ? ' | one-shot' : ''}\n  task: ${j.task}`).join("\n");
  },
  { name: "cron_list", description: "List all cron jobs with their IDs.", schema: z.object({}) },
);

export const cronRemoveTool = lcTool(
  async ({ id }: { id: string }) => {
    const { removeCronJob, getCronJob } = await import("@/services/cron.js");
    const job = getCronJob(id);
    if (!job) return `Cron job not found: ${id}`;
    await removeCronJob(id);
    return `Cron job removed: ${job.name} (${id})`;
  },
  { name: "cron_remove", description: "Remove a cron job by its ID.", schema: z.object({ id: z.string().describe("cron job ID, e.g. cron_abc123") }) },
);

export const tools = [bashTool, readTool, writeTool, findTool, memorySearchTool, memoryAddTool, cronAddTool, cronListTool, cronRemoveTool];
export const toolNames = ["bash", "read", "write", "find", "memory_search", "memory_add", "cron_add", "cron_list", "cron_remove"];
