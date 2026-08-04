// Cron tools — schedule, list, and remove session-scoped cron jobs. The
// `cron` service lives at @/services/cron.js; these are just the LangChain
// tool wrappers + schemas.
import { z } from "zod";
import { basename } from "path";
import { lcTool, ToolMeta } from "@/agents/core/tool.js";
import { DEFAULT_SESSION } from "@/agents/core/state.js";

export const cronListTool = ToolMeta({ displayKeys: [], readOnly: true })(
  lcTool(
    async (_args: Record<string, never>, config?: any) => {
      const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
      const { listCronJobs } = await import("@/services/scheduler/cron.js");
      // Session-scoped: only jobs this session created (cron_add stamps the
      // sessionId on create). One line per job — id first so cron_remove can
      // lift it directly.
      const jobs = (await listCronJobs()).filter((j) => j.sessionId === sid);
      if (!jobs.length) return "No cron jobs in this session.";
      return jobs
        .map((j) => `[${j.id}] ${j.name} | ${j.cron}${j.runOnce ? " | one-shot" : ""} | ${j.enabled ? "enabled" : "disabled"} | ${new Date(j.createdAt).toISOString().slice(0, 19)}${j.workdir ? ` | dir: ${basename(j.workdir)}` : ""} | ${j.task.slice(0, 100)}`)
        .join("\n");
    },
    {
      name: "cron_list",
      description:
        "List the cron jobs created in the current session with id, name, schedule, enabled state, and prompt. " +
        "Use before cron_remove to discover job ids. One line per job.",
      schema: z.object({}),
    },
  ),
);

export const cronAddTool = ToolMeta({ displayKeys: ["name", "cron"], mutates: true })(
  lcTool(
    async ({ name, cron, task, runOnce }: { name: string; cron: string; task: string; runOnce?: boolean }, config?: any) => {
      const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
      const workdir = config?.configurable?.cwd;
      const { addCronJob } = await import("@/services/scheduler/cron.js");
      const id = await addCronJob(name, cron, task, sid, { runOnce, workdir });
      const now = new Date().toISOString();
      return `Cron job created — id: ${id} | name: ${name} | schedule: ${cron} | created: ${now}` + (runOnce ? " | one-shot" : "") + (workdir ? ` | workdir: ${workdir}` : "");
    },
    {
      name: "cron_add",
      description:
        "Schedule a recurring or one-shot task using a cron expression. " +
        "The task is a natural language prompt that the agent will execute at each scheduled interval. " +
        "Jobs are persisted and survive process restarts. " +
        "Supports standard 5-field cron syntax (minute, hour, day-of-month, month, day-of-week). " +
        "Set runOnce to true for one-shot tasks that are automatically deleted after their first execution. " +
        "Use this tool for periodic checks (e.g., daily health monitoring, hourly data refresh), " +
        "scheduled notifications, deferred one-off tasks, or any time-based automation. " +
        "Each job is scoped to the current session and runs anchored to the session's working directory. " +
        "Returns a unique job ID for tracking and cancellation.",
      schema: z.object({
        name: z
          .string()
          .describe("A unique, human-readable name for the cron job. Used for identification in logs and management."),
        cron: z
          .string()
          .describe(
            "Standard 5-field cron expression. Format: minute hour day-of-month month day-of-week. " +
              "Examples: '0 9 * * *' (daily at 9:00 AM), '*/5 * * * *' (every 5 minutes), " +
              "'0 0 1 * *' (midnight on the first of each month). " +
              "Day-of-week: 0-6 (Sunday=0). Supports */step, ranges (1-5), and lists (1,3,5).",
          ),
        task: z
          .string()
          .describe(
            "The natural language prompt for the agent to execute at each interval. " +
              "Describe what the agent should do as you would in a conversation. " +
              "For example: 'Check the /logs directory for any error files created in the last hour and summarize findings'.",
          ),
        runOnce: z
          .boolean()
          .optional()
          .describe(
            "If true, the job is automatically deleted after its first successful execution. " +
              "Useful for deferred one-off tasks. Defaults to false (recurring).",
          ),
      }),
    },
  ),
);

export const cronRemoveTool = ToolMeta({ displayKeys: ["id"], mutates: true })(
  lcTool(
    async ({ id }: { id: string }) => {
      const { removeCronJob, getCronJob } = await import("@/services/scheduler/cron.js");
      const existing = await getCronJob(id);
      if (!existing) return `Cron job ${id} not found.`;
      await removeCronJob(id);
      return `Cron job removed — id: ${id} | name: ${existing.name}`;
    },
    {
      name: "cron_remove",
      description:
        "Permanently delete a cron job by id: stops the schedule, deletes its job file + run history, and removes its scratch session. " +
        "Find the id with cron_list first. Irreversible.",
      schema: z.object({
        id: z.string().describe("The cron job id (from cron_list)."),
      }),
    },
  ),
);
