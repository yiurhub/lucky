import type { BuiltinCommandModule, LocalJSXContext } from "./registry.js";

export const call = async (args: string, context: LocalJSXContext) => {
  const parts = args.trim().split(/\s+/);
  const sub = parts[0];

  if (!sub) {
    const { openPicker } = await import("../stores/picker-store.js");
    openPicker("cron");
    return { type: "skip" };
  }

  if (sub === "list") {
    const { listCronJobs } = await import("@/services/scheduler/cron.js");
    const jobs = await listCronJobs();
    const text = jobs.map((j) => `  [${j.id}] ${j.name} — ${j.cron}`).join("\n") || "No cron jobs";
    return { type: "text", value: text };
  }

  if (sub === "info" && parts[1]) {
    const { getCronJob } = await import("@/services/scheduler/cron.js");
    const j = await getCronJob(parts[1]);
    if (!j) return { type: "text", value: `Cron job "${parts[1]}" not found` };
    return { type: "text", value: `${j.name}\n  cron: ${j.cron}\n  enabled: ${j.enabled}\n  session: ${j.sessionId}\n  task: ${j.task}` };
  }

  return { type: "text", value: "Usage: /cron list | /cron info <id>" };
};
