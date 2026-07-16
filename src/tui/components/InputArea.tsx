import React, { useState, useEffect, useMemo, useRef, type FC } from "react";
import { Box, Text, useInput, useWindowSize } from "ink";
import { ComposerPrimitive, useAui, useAuiState } from "@assistant-ui/react-ink";
import { MultilineInput } from "ink-prompt";
import { existsSync, readFileSync, appendFileSync, mkdirSync } from "fs";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";
import { colors, border, sizes, glyphs } from "../design/tokens.js";
import { useInterruptActive } from "./InterruptProvider.js";
import { useMode } from "../mode-store.js";
import type { AgentMode } from "@/agents/state.js";
import { useOpenPicker } from "../picker-store.js";
import { useMonitorAgent } from "../hooks/use-split.js";
import { getCommandDefs, type CommandDef } from "../commands-registry.js";
import { rankCommandDefs } from "../commands/commandSuggestions.js";
import { CommandMenu, MentionMenu } from "./primitives/index.js";
import { listAgents } from "@/agents/registry.js";

export const InputArea: FC<{ sessionId: string }> = ({ sessionId }) => {
  const aui = useAui();
  const pickerOpen = useOpenPicker();
  const storeText = useAuiState((s) => s.composer.text);
  const mode = useMode();
  // MultilineInput self-sizes to the terminal width — it does not fill its
  // flex parent — so hand it the bordered row's real column budget: terminal
  // width minus the inline `❯ ` glyph, halved when the monitor pane splits the
  // row 50/50 (both halves are flexGrow=1).
  const { columns } = useWindowSize();
  const monitorAgent = useMonitorAgent();
  const inputWidth = Math.max(20, (monitorAgent ? Math.floor(columns / 2) : columns) - 2);
  const [sel, setSel] = useState(0);
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const interruptActive = useInterruptActive();

  useEffect(() => {
    // Single shared history file at ~/.lucky/sessions/history.jsonl,
    // filtered per sessionId so ↑/↓ recall walks the current session's
    // inputs (TUI owns the file lifecycle).
    try {
      const path = join(getLuckyDir(), "sessions", "history.jsonl");
      if (existsSync(path)) {
        const raw = readFileSync(path, "utf-8");
        const inputs = raw.split("\n").filter(Boolean).map((l: string) => {
          try {
            const row = JSON.parse(l);
            return row?.sessionId === sessionId && typeof row.input === "string" ? row.input : null;
          } catch { return null; }
        }).filter((x: string | null): x is string => !!x).reverse();
        setHistory(inputs);
      }
    } catch {}
  }, [sessionId]);

  const showCommands = storeText.startsWith("/");
  const lower = showCommands ? storeText.slice(1).toLowerCase() : "";
  const spaceIdx = lower.indexOf(" ");
  const parentToken = spaceIdx >= 0 ? `/${lower.slice(0, spaceIdx)}` : "";
  const allDefs = useMemo(() => getCommandDefs(), []);
  // Level 2: text is `/parent …` and that parent has subcommands → show them.
  const parent = parentToken
    ? allDefs.find((d) => d.subcommands && d.name.toLowerCase() === parentToken)
    : undefined;
  const matches = useMemo(() => {
    if (!showCommands) return [];
    if (parent) {
      const subQuery = lower.slice(spaceIdx + 1).trim();
      return parent.subcommands!.filter((s) => s.name.toLowerCase().includes(subQuery));
    }
    return rankCommandDefs(storeText, allDefs);
  }, [showCommands, storeText, lower, parent, allDefs, spaceIdx]);
  const idx = Math.min(sel, Math.max(0, matches.length - 1));
  const commandActive = matches.length > 0;

  // @ mention popover — scan for the last `@` at a word boundary and
  // filter agents by the partial name typed after it. Skips email-like
  // `foo@bar` by requiring the preceding character (if any) to be
  // whitespace or start-of-string. If the user has typed past the
  // partial (whitespace appears after), the popover closes.
  const mentionActive = !commandActive && (() => {
    const atIdx = storeText.lastIndexOf("@");
    if (atIdx < 0) return false;
    if (atIdx > 0 && !/\s/.test(storeText[atIdx - 1])) return false;
    const partial = storeText.slice(atIdx + 1);
    if (/\s/.test(partial)) return false;
    return true;
  })();
  const mentionMatches = useMemo(() => {
    if (!mentionActive) return [];
    const atIdx = storeText.lastIndexOf("@");
    const partial = storeText.slice(atIdx + 1).toLowerCase();
    const all = listAgents().map((a) => a.name);
    return partial ? all.filter((n) => n.toLowerCase().startsWith(partial)) : all;
  }, [mentionActive, storeText]);
  const mentionIdx = mentionActive ? Math.min(sel, Math.max(0, mentionMatches.length - 1)) : 0;

  const insertMention = (name: string): void => {
    const atIdx = storeText.lastIndexOf("@");
    if (atIdx < 0) return;
    const after = storeText.slice(atIdx + 1);
    const spaceIdx = after.indexOf(" ");
    const partialEnd = spaceIdx >= 0 ? atIdx + 1 + spaceIdx : storeText.length;
    const next = storeText.slice(0, atIdx) + `@${name} ` + storeText.slice(partialEnd);
    aui.composer().setText(next);
  };

  useInput(
    (_, key) => {
      if (commandActive) {
        // Insert value depends on level: L2 → `parent sub`; L1 parent →
        // `parent ` (trailing space reveals the second step); L1 leaf → name.
        // `parent.name` and `m.name` already include the leading `/`, so
        // concatenating as-is gives exactly one slash at the start — the
        // previous code did `/${parent.name}` which produced `//memory list`.
        const insert = (m: CommandDef) =>
          parent ? `${parent.name} ${m.name}` : m.subcommands ? `${m.name} ` : m.name;
        if (key.upArrow) setSel((s) => Math.max(0, s - 1));
        else if (key.downArrow) setSel((s) => Math.min(matches.length - 1, s + 1));
        else if (key.tab) aui.composer().setText(insert(matches[idx]));
        else if (key.return) {
          submittingRef.current = true;
          aui.composer().setText(insert(matches[idx]));
          aui.composer().send();
          setTimeout(() => { submittingRef.current = false; }, 0);
        }
        return;
      }
      if (mentionActive) {
        if (key.upArrow) setSel((s) => Math.max(0, s - 1));
        else if (key.downArrow) setSel((s) => Math.min(mentionMatches.length - 1, s + 1));
        else if (key.tab) { insertMention(mentionMatches[mentionIdx]); return; }
        // Don't intercept Enter when no matches — let normal submit happen.
      }
      if (!key.upArrow && !key.downArrow) return;
      if (history.length === 0) return;
      let nextIdx: number;
      if (key.upArrow) nextIdx = Math.min(histIdx + 1, history.length - 1);
      else nextIdx = Math.max(histIdx - 1, -1);
      setHistIdx(nextIdx);
      aui.composer().setText(nextIdx >= 0 ? history[nextIdx] : "");
    },
    // Disable the input while a picker is open — the picker's own
    // useInput owns the keyboard. Without this, typing reaches the
    // composer behind the picker, and the history up/down shortcut
    // still scrolls the picker's index, causing the two UIs to fight.
    { isActive: !interruptActive && pickerOpen === null },
  );

  const submittingRef = useRef(false);

  const handleChange = (v: string) => {
    if (submittingRef.current) return;
    aui.composer().setText(v);
  };

  const handleSubmit = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    submittingRef.current = true;
    if (!trimmed.startsWith("/")) {
      setHistory((h) => [trimmed, ...h.filter((x) => x !== trimmed)].slice(0, 100));
      try {
        // Single shared append-only log at ~/.lucky/sessions/history.jsonl;
        // each line carries its sessionId. TUI owns the file lifecycle.
        const path = join(getLuckyDir(), "sessions", "history.jsonl");
        appendFileSync(path, JSON.stringify({ sessionId, input: trimmed, timestamp: Date.now() }) + "\n");
      } catch {}
    }
    setHistIdx(-1);
    aui.composer().setText(trimmed);
    aui.composer().send();
    setTimeout(() => { submittingRef.current = false; }, 0);
  };

  const ignoreInput = (_input: string, key: any) => {
    if (commandActive) return key.upArrow || key.downArrow || key.tab || key.return;
    if (mentionActive) return key.upArrow || key.downArrow || key.tab;
    // During an interrupt the approval/ask UI above owns the arrow keys;
    // ignore them here so typing stays available without fighting the
    // selector. Return is kept so a typed message can still override.
    if (interruptActive) return key.upArrow || key.downArrow;
    // Picker open — picker's own useInput owns every key. Block all
    // input from reaching this composer so the two UIs don't fight.
    if (pickerOpen !== null) return true;
    return history.length > 0 && (key.upArrow || key.downArrow);
  };

  return (
    <ComposerPrimitive.Root flexDirection="column">
      <Box flexDirection="column">
        <Box
          borderStyle={border.input}
          borderLeft={false}
          borderRight={false}
          borderColor={colors.promptBorder}
          flexDirection="row"
          width="100%"
        >
          <Text>{glyphs.prompt} </Text>
          <Box flexGrow={1} flexShrink={1}>
            <MultilineInput
              width={inputWidth}
              value={storeText}
              onChange={handleChange}
              onSubmit={handleSubmit}
              ignoreInput={ignoreInput}
              showCursor
              placeholder={interruptActive ? "Respond above, or type to override…" : "Message…  (/ for commands)"}
              maxHeight={sizes.multilineMaxHeight}
              pasteThreshold={sizes.pasteThreshold}
              formatPastePlaceholder={(n: number) => `[Pasted block #${n}]`}
            />
          </Box>
        </Box>

        <PromptHint suppress={storeText.length > 0} loading={interruptActive} mode={mode} />
        <CommandMenu defs={matches} selected={idx} />
        <MentionMenu names={mentionMatches} selected={mentionIdx} />
      </Box>
    </ComposerPrimitive.Root>
  );
};

// CC permissionMode symbols/titles/colors (PermissionMode.ts). default renders
// no indicator; the other three show "<symbol> <title> on (shift+tab to cycle)".
const MODE_META: Record<Exclude<AgentMode, "default">, { symbol: string; title: string; color: string }> = {
  plan: { symbol: "⏸", title: "plan mode", color: colors.planMode },
  "accept-edits": { symbol: "⏵⏵", title: "accept edits", color: colors.autoAccept },
  "bypass-permissions": { symbol: "⏵⏵", title: "bypass permissions", color: colors.ccError },
};

/** CC PromptInputFooterLeftSide — a dim hint row under the input border.
 *  Empty input: an active mode shows its indicator (+ the cycle hint, which
 *  App.tsx binds to shift+tab), else "? for shortcuts". Loading: "esc to
 *  interrupt". Suppressed once the user types (CC suppressHint). */
const PromptHint: FC<{ suppress: boolean; loading: boolean; mode: AgentMode }> = ({ suppress, loading, mode }) => {
  if (suppress) return null;
  if (loading) return <Text dimColor>esc to interrupt</Text>;
  const meta = mode === "default" ? null : MODE_META[mode];
  if (meta) {
    return (
      <Text>
        <Text color={meta.color}>{meta.symbol} {meta.title} on</Text>
        <Text dimColor> (shift+tab to cycle)</Text>
      </Text>
    );
  }
  return <Text dimColor>? for shortcuts</Text>;
};
