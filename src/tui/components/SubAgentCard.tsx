import React, { type FC, useMemo } from "react";
import { Box, Text } from "ink";
import { toolDisplayLabel } from "@/agents/tools.js";
import { colors, sizes } from "../design/tokens.js";
import { useSubagentChunks } from "../subagent-store.js";
import { Spinner, StatusGlyph, TreeBranch } from "./primitives/index.js";
import { FoldResult } from "./DiffView.js";

/** Trailing-character window for each stream — a sub-agent can run long and
 *  the TUI has no scrollback, so we keep the most recent slice rather than the
 *  whole transcript (which would also starve React with one growing string). */
const TEXT_TAIL = 2000;
const THINK_TAIL = 800;

/** One inline sub-agent's live stream, rendered under the parent `task` tool
 *  card. Reads the chunk log the App.tsx SUBAGENT_STREAM handler routes in,
 *  reduces it once per append into text / thinking / nested-tool rows, and
 *  mirrors the main tool-card visual language (branch connector, status glyph,
 *  display-key label) so a sub-agent reads like a nested assistant turn. */
export const SubAgentCard: FC<{ toolCallId: string; done?: boolean; summary?: string }> = ({ toolCallId, done, summary }) => {
  const chunks = useSubagentChunks(toolCallId);
  const view = useMemo(() => reduceChunks(chunks), [chunks]);
  const hasContent = Boolean(view.text || view.thinking || view.tools.length);

  // Nothing streamed yet. While running that's a spinner; once finished it
  // means the live store is empty (a task reloaded from checkpoint history —
  // the store only holds the current process's streams), so fall back to the
  // tool's summary string rather than a misleading "working…" indicator.
  if (!hasContent) {
    return (
      <TreeBranch>
        {done ? (
          summary ? <FoldResult text={summary} /> : <Text dimColor>(no sub-agent output)</Text>
        ) : (
          <Box>
            <Spinner />
            <Text dimColor> sub-agent working…</Text>
          </Box>
        )}
      </TreeBranch>
    );
  }

  return (
    <TreeBranch>
      <Box flexDirection="column">
        {view.thinking && <Text dimColor wrap="truncate">{view.thinking}</Text>}
        {view.text && <Text wrap="truncate">{view.text}</Text>}
        {view.tools.map((t) => (
          <Box key={t.key} flexDirection="row">
            <StatusGlyph status={t.done ? "ok" : "running"} />
            <Text color={colors.tool}> {t.name}</Text>
            {t.label && <Text dimColor> {t.label}</Text>}
          </Box>
        ))}
      </Box>
    </TreeBranch>
  );
};

type SubTool = { key: string; name: string; label: string; done: boolean };

/** Fold a flat chunk log into a render model. Each `thinking_start` starts a
 *  fresh thought (so consecutive thoughts don't concatenate), `tool_end`
 *  closes the last open tool of the same name (sub-agents run their tools
 *  sequentially, so name-match is unambiguous). */
function reduceChunks(chunks: any[]): { text: string; thinking: string; tools: SubTool[] } {
  let text = "";
  let thinking = "";
  const tools: SubTool[] = [];
  for (const c of chunks) {
    if (typeof c === "string") text = (text + c).slice(-TEXT_TAIL);
    else if (c?.type === "token") text = (text + (c.content ?? "")).slice(-TEXT_TAIL);
    else if (c?.type === "thinking") thinking = (thinking + (c.content ?? "")).slice(-THINK_TAIL);
    else if (c?.type === "thinking_start") thinking = "";
    else if (c?.type === "tool_start") {
      tools.push({
        key: c.toolCallId ?? `${c.name}-${tools.length}`,
        name: c.name || "?",
        label: toolDisplayLabel(c.name, c.input).slice(0, sizes.argLabelMax),
        done: false,
      });
    } else if (c?.type === "tool_end") {
      for (let i = tools.length - 1; i >= 0; i--) {
        if (tools[i].name === c.name && !tools[i].done) { tools[i].done = true; break; }
      }
    }
  }
  return { text, thinking, tools };
}
