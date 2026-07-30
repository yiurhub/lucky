// Web search tool — public-web lookup via @/services/web-search.js. The
// service picks provider/keys from config; the tool itself is a thin wrapper
// that formats results as a numbered list the LLM can quote/cite directly.
import { z } from "zod";
import { lcTool, ToolMeta } from "@/agents/core/tool.js";
import { searchWeb } from "@/services/search/web-search.js";

export const webSearchTool = ToolMeta({ displayKeys: ["query"], timing: true, readOnly: true })(
  lcTool(
    async ({ query, limit }: { query: string; limit?: number }) => {
      try {
        const results = await searchWeb(query, limit);
        if (results.length === 0) return `No results for "${query}".`;
        // Format as a flat list the LLM can quote/cite directly.
        return results
          .map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}`)
          .join("\n\n");
      } catch (e: any) {
        // Surface the failure cleanly so the LLM can decide to retry or
        // fall back to other sources.
        return `websearch failed: ${e.message ?? e}`;
      }
    },
    {
      name: "web_search",
      description:
        "Search the public web for current information. Use this when the answer requires " +
        "facts you cannot know from local files or memory (recent events, public docs, lookups " +
        "by topic). Returns the top results as numbered entries with title, URL, and snippet. " +
        "Cite the URL of any fact you repeat back to the user. Do NOT use this for code-search " +
        "inside the workspace — use the `find` / `bash` / `read` tools instead.",
      schema: z.object({
        query: z
          .string()
          .describe(
            "The search query. Use concrete nouns and named entities; " +
              "for multi-part questions prefer one focused query per call over a vague compound.",
          ),
        limit: z
          .number()
          .int()
          .min(1)
          .optional()
          .describe("Maximum number of results to return. Defaults to 8."),
      }),
    },
  ),
);