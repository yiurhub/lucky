import React, { useEffect, useState, type FC } from "react";
import { Box, Text, useInput } from "ink";
import { listAllTasks, type Task, type TaskStatus } from "@/services/scheduler/task.js";
import { closePicker } from "@/tui/stores/picker-store.js";
import { colors, spacing } from "@/tui/design/tokens.js";

/** Tasks picker — opened by `/tasks`. Lists every task in the active
 *  session with status badge, name, and last update time. Previously
 *  this was a copy-paste of AgentsPanel; now it actually renders tasks. */
const DOT: Record<TaskStatus, string> = {
  pending: "○",
  running: "●",
  paused: "◐",
  completed: "✓",
  failed: "✗",
  cancelled: "⊘",
};
const DOT_COLOR: Record<TaskStatus, string> = {
  pending: colors.muted,
  running: colors.tool,
  paused: colors.warn,
  completed: colors.ok,
  failed: colors.err,
  cancelled: colors.muted,
};

function fmtAgo(ts: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}

export const TasksPanel: FC<{ sessionId: string }> = ({ sessionId }) => {
  const [tasks, setTasks] = useState<Task[]>([]);

  useEffect(() => {
    let cancelled = false;
    const refresh = async (): Promise<void> => {
      try {
        const all = await listAllTasks();
        if (!cancelled) setTasks(all.filter((t) => t.sessionId === sessionId));
      } catch { /* keep last */ }
    };
    void refresh();
    const id = setInterval(refresh, 1000);
    return () => { cancelled = true; clearInterval(id); };
  }, [sessionId]);

  useInput((_, key) => {
    if (key.escape) closePicker();
  }, { isActive: true });

  const byStatus = tasks.reduce<Record<TaskStatus, number>>((acc, t) => {
    acc[t.status]++; return acc;
  }, { pending: 0, running: 0, paused: 0, completed: 0, failed: 0, cancelled: 0 });
  const summary = tasks.length === 0
    ? "no tasks"
    : `${tasks.length} task${tasks.length === 1 ? "" : "s"} · ${byStatus.running} running · ${byStatus.completed} done`;

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={colors.brand} paddingX={1} marginY={spacing.sectionGap}>
      <Box>
        <Text bold>Tasks</Text>
        <Text>  </Text>
        <Text>{summary}</Text>
        <Box flexGrow={1} />
        <Text dimColor>Esc close</Text>
      </Box>
      {tasks.length === 0 ? (
        <Text dimColor>  no tasks in session "{sessionId}"</Text>
      ) : (
        tasks.map((t) => (
          <Box key={t.id} flexDirection="column">
            <Box>
              <Text color={DOT_COLOR[t.status]}>{DOT[t.status]} </Text>
              <Text bold>{t.name}</Text>
              <Text dimColor> · {t.status}</Text>
              <Text dimColor> · {fmtAgo(t.updatedAt)}</Text>
            </Box>
            <Box marginLeft={4}>
              <Text dimColor>{t.description.slice(0, 80) || "—"}</Text>
            </Box>
          </Box>
        ))
      )}
    </Box>
  );
};