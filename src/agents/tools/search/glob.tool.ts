// Glob (CC GlobTool/prompt.ts) — fast file pattern matching, sorted by mtime.
// Internal shim that delegates to the local fast-glob binding + filesystem.listFiles
// (which already excludes node_modules/.git). Sort by mtime desc so newest files surface.
import fs from "fs";
import fg from "fast-glob";
import { resolve } from "path";
import { z } from "zod";
import { lcTool, ToolMeta } from "@/agents/core/tool.js";

const GLOB_DESCRIPTION =
  "- Fast file pattern matching tool that works with any codebase size\n" +
  '- Supports glob patterns like "**/*.js" or "src/**/*.ts"\n' +
  "- Returns matching file paths sorted by modification time\n" +
  "- Use this tool when you need to find files by name patterns\n" +
  "- When you are doing an open ended search that may require multiple rounds of globbing and grepping, use the Agent tool instead";

const globSchema = z.object({
  pattern: z.string().describe('The glob pattern to match files against, e.g. "**/*.js" or "src/**/*.ts".'),
  path: z.string().optional().describe("The directory to search in. Defaults to the workspace root."),
});

export const globTool = ToolMeta({ displayKeys: ["pattern"], readOnly: true, userFacingName: "Glob" })(
  lcTool(
    async ({ pattern, path }, config?: any) => {
      const cwd = path ?? config?.configurable?.cwd ?? process.cwd();
      const matched = await fg(pattern, {
        cwd: resolve(cwd),
        onlyFiles: true,
        dot: false,
        followSymbolicLinks: false,
        suppressErrors: true,
        ignore: ["**/node_modules/**", "**/.git/**"],
        absolute: false,
      });
      if (matched.length === 0) return "No files matched.";
      // mtime sort desc — newest wins. Cap to 200 to keep the tool result bounded.
      const stat = await Promise.all(
        matched.slice(0, 200).map(async (p) => {
          try {
            const s = await fs.promises.stat(resolve(cwd, p));
            return { p, mt: s.mtimeMs };
          } catch {
            return { p, mt: 0 };
          }
        }),
      );
      stat.sort((a, b) => b.mt - a.mt);
      return stat.map((s) => s.p).join("\n");
    },
    {
      name: "glob",
      description: GLOB_DESCRIPTION,
      schema: globSchema,
    },
  ),
);
