import React, { useEffect, useState, type FC } from "react";
import { listCronJobs, type CronJob } from "@/services/scheduler/cron.js";
import type { CommandResult } from "@/tui/hooks/use-command-handler.js";
import { DataPicker } from "./DataPicker.js";

/** Pick a cron job to inspect. Async load (filesystem walk). */
export const CronPicker: FC<{ onRun: (cmd: string) => Promise<CommandResult> }> = ({ onRun }) => {
  const [items, setItems] = useState<CronJob[]>([]);
  useEffect(() => { listCronJobs().then(setItems).catch(() => setItems([])); }, []);
  return (
    <DataPicker<CronJob>
      title="Cron jobs"
      items={items}
      getKey={(j) => j.id}
      render={(j) => `${j.name} (${j.cron})`}
      renderDetail={(j) => `${j.enabled ? "enabled" : "disabled"} · ${j.task.slice(0, 60)}`}
      onSelect={(j) => onRun(`/cron info ${j.id}`)}
      empty="no cron jobs"
    />
  );
};
