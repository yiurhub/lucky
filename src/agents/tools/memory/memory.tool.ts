// Memory tool (curated MD notes — always on, like bash/web_search). Single
// entry point with two shapes: a lone action+content/old_text, or an
// `operations` batch applied atomically against the final char budget.
// Whole-entry semantics: old_text is a short unique substring identifying
// an entry; the WHOLE entry is replaced/removed. Writes notify the active
// external Provider (fireMemoryWrite) for L1 → L4 mirroring.
import { z } from "zod";
import { lcTool, ToolMeta } from "@/agents/core/tool.js";
import { DEFAULT_SESSION } from "@/agents/core/state.js";

export const memoryTool = ToolMeta({ displayKeys: ["target", "action", "operations"], riskLevel: "low", mutates: true })(
  lcTool(
    async (
      {
        target = "memory",
        action,
        content,
        old_text,
        operations,
      }: {
        target?: "memory" | "user";
        action?: "add" | "replace" | "remove";
        content?: string;
        old_text?: string;
        operations?: Array<{ action: "add" | "replace" | "remove"; content?: string; old_text?: string }>;
      },
      config?: any,
    ) => {
      const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
      const mn = await import("@/services/memory/memory-notes.js");
      const { fireMemoryWrite } = await import("@/services/providers/memory/hooks.js");
      let r: ReturnType<typeof mn.addEntry>;
      if (operations && operations.length) r = mn.applyBatch(target, operations);
      else if (action === "add") r = mn.addEntry(target, content ?? "");
      else if (action === "replace") r = mn.replaceEntry(target, old_text ?? "", content ?? "");
      else if (action === "remove") r = mn.removeEntry(target, old_text ?? "");
      else r = { ok: false, target, reason: "empty", charCount: 0, charLimit: 0, note: "provide action+content/old_text, or operations" };
      if (r.ok) {
        // Mirror non-remove writes to the active Provider (L1 → L4).
        const written =
          operations && operations.length
            ? operations.filter((o) => o.action !== "remove").map((o) => o.content ?? "")
            : action === "remove"
              ? []
              : [content ?? ""];
        for (const w of written.filter(Boolean)) void fireMemoryWrite({ sessionId: sid }, target, w);
      }
      return JSON.stringify(r);
    },
    {
      name: "memory",
      description:
        "Save durable facts to persistent memory (MEMORY.md / USER.md) that survive across sessions. " +
        "Memory is injected into every future turn as a frozen snapshot, so keep entries compact and high-signal.\n\n" +
        "HOW: make ALL changes in ONE call via an 'operations' array (each item: {action, content?, old_text?}). " +
        "The batch applies atomically and the char limit is checked only on the FINAL result — so one call can " +
        "remove/replace stale entries to free room AND add new ones, even when an add alone would overflow. " +
        "Use the bare action/content/old_text fields only for a single lone change.\n\n" +
        "WHEN: save proactively when the user states a preference, correction, or personal detail, or you learn a " +
        "stable fact about their environment, conventions, or workflow. Priority: user preferences & corrections > " +
        "environment facts > procedures. The best memory stops the user repeating themselves.\n\n" +
        "IF FULL: an add is rejected with the current entries shown. Reissue as ONE batch that removes or shortens " +
        "enough stale entries and adds the new one together.\n\n" +
        "TARGETS: 'user' = who the user is (name, role, preferences, style). 'memory' = your notes (environment, " +
        "conventions, tool quirks, lessons).\n\n" +
        "replace/remove: old_text is a SHORT UNIQUE SUBSTRING identifying the WHOLE entry — the entire entry is " +
        "replaced or removed, not just the substring. Skip trivial/obvious info, raw data dumps, and task progress.",
      schema: z.object({
        target: z.enum(["memory", "user"]).describe("'memory' = your personal notes; 'user' = the user profile."),
        action: z.enum(["add", "replace", "remove"]).optional().describe("Single-op action. Omit when using 'operations'."),
        content: z.string().optional().describe("Entry content. Required for add/replace (single-op)."),
        old_text: z.string().optional().describe("Short unique substring identifying the whole entry to replace/remove (single-op)."),
        operations: z
          .array(
            z.object({
              action: z.enum(["add", "replace", "remove"]),
              content: z.string().optional().describe("Entry content for add/replace."),
              old_text: z.string().optional().describe("Substring identifying the entry for replace/remove."),
            }),
          )
          .optional()
          .describe("Batch applied atomically in one call; char limit checked on the FINAL result. Preferred for multiple changes or consolidating to make room."),
      }),
    },
  ),
);
