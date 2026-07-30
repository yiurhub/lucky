import React, { useState, useEffect, useMemo, useRef, type FC } from "react";
import { Box, Text, useInput, useWindowSize } from "ink";
import figures from "figures";
import { ComposerPrimitive, useAui, useAuiState } from "@/tui/stubs/aui-react-ink.js";
import { MultilineInput } from "ink-prompt";
import { existsSync, readFileSync, appendFileSync, mkdirSync } from "fs";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";
import { colors, border, sizes, glyphs } from "@/tui/design/tokens.js";
import { useInterruptActive } from "@/tui/components/InterruptProvider.js";
import { useMode } from "@/tui/stores/mode-store.js";
import type { AgentMode } from "@/agents/core/state.js";
import { useOpenPicker } from "@/tui/stores/picker-store.js";
import { useMonitorAgent } from "@/tui/hooks/use-split.js";
import { getCommandDefs, rankCommandDefs, type CommandDef } from "@/tui/commands/registry.js";
import { CommandMenu, MentionMenu } from "./index.js";
import { PromptHint } from "./PromptHint.js";
import { listAgents } from "@/agents/core/registry.js";
import { usePhase } from "@/tui/stores/phase-store.js";

/** CC `PromptInputModeIndicator.tsx` port: the prompt char is `❯` in
 *  normal modes (with `dimColor={isLoading}` when a turn is running),
 *  `!` in bash mode (with `bashBorder` color). Teammate color overrides
 *  the default color when set. Without this the user sees a static `❯`
 *  even while the agent streams tokens — CC dims it as a visual
 *  "stand-by" cue. lucky has no bash mode today; the conditional keeps
 *  the structure so future bash/agent-view modes plug in without a
 *  rewrite. */
const PromptChar: FC<{
  mode: AgentMode;
  isLoading: boolean;
  viewingAgentName?: string;
  themeColor?: string;
}> = ({ mode, isLoading, viewingAgentName, themeColor }) => {
  const color = themeColor;
  if (viewingAgentName) {
    return <Text color={color} dimColor={isLoading}>{figures.pointer} </Text>;
  }
  // ponytail: lucky's AgentMode has no `bash` branch; the conditional
  // is left so the shape stays CC-parity and bash mode (if added) wires
  // through without rewriting this file.
  // if (mode === "bash") {
  //   return <Text color="bashBorder" dimColor={isLoading}>! </Text>;
  // }
  return <Text color={color} dimColor={isLoading}>{figures.pointer} </Text>;
};

/** CC `getBorderColor()` port: the prompt border switches colour by
 *  mode so the user can see accept-edits / plan / bypass at a glance.
 *  Lucky uses CC's exact rgb values from design/tokens.ts (the darkTheme
 *  block) so the chrome matches. */
function getInputBorderColor(mode: AgentMode, isLoading: boolean): string {
  if (isLoading) return colors.promptBorderShimmer;
  if (mode === "plan") return colors.planMode;
  if (mode === "accept-edits") return colors.autoAccept;
  if (mode === "bypass-permissions") return colors.permission;
  return colors.promptBorder;
}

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
  const [phase] = usePhase();
  const isLoading = interruptActive || (phase !== "init" && phase !== "done");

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

  // CC parity: when the user types a command (e.g. `/compact`), show the
  // args hint as dim placeholder text — even before they type a space.
  // CC: `showArgumentHint = Boolean(argumentHint && value && commandWithoutArgs && value.startsWith("/"))`
  const commandPlaceholder = (() => {
    if (!showCommands) return null;
    const cmdName = lower.startsWith("/") ? lower.slice(1).trim() : "";
    if (!cmdName) return null;
    const cmd = allDefs.find((d) => d.name.slice(1).toLowerCase() === cmdName);
    if (cmd?.args) return `<${cmd.args.replace(/[\[\]]/g, "")}>`;
    return null;
  })();
  // Level 2: text is `/parent …` and that parent has subcommands → show them.
  const parent = parentToken
    ? allDefs.find((d) => d.subcommands && d.name.toLowerCase() === parentToken)
    : undefined;
  const matches = useMemo(() => {
    if (!showCommands) return [];
    if (parent) {
      const subQuery = lower.slice(spaceIdx + 1).trim();
      return parent.subcommands!.filter((s: any) => s.name.toLowerCase().includes(subQuery));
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
        else if (key.tab) {
          // Tab fills the composer with the selected match. assistant-ui's
          // setText is async — without an await MultilineInput still shows
          // the OLD prefix next paint (Tab "fills but text doesn't change").
          // Awaiting it before returning makes the buffer reflect on the
          // next render pass.
          const finalText = insert(matches[idx]);
          void (async () => { await aui.composer().setText(finalText); })();
        } else if (key.return) {
          // Set text then send in the SAME microtask — assistant-ui's
          // setText is async, and a synchronous send() afterwards reads
          // the previous composer state. Race is "command echo of the
          // previous prefix" / "tab fills but Enter sends nothing".
          // Awaiting closes the window.
          submittingRef.current = true;
          const finalText = insert(matches[idx]);
          setHistIdx(-1);
          void (async () => {
            try {
              await aui.composer().setText(finalText);
              aui.composer().send();
            } finally {
              setTimeout(() => { submittingRef.current = false; }, 0);
            }
          })();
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
      void aui.composer().setText(nextIdx >= 0 ? history[nextIdx] : "");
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
        {/* CC layout: suggestion popup (CommandMenu / MentionMenu) lives
            ABOVE the input border — the user's eye lands on suggestions
            before the prompt caret. Previously rendered below the
            bordered row + the "esc to interrupt" hint, which made the
            slash command suggestion read as a status footer. */}
        <CommandMenu defs={matches} selected={idx} />
        <MentionMenu names={mentionMatches} selected={mentionIdx} />
        <Box
          borderStyle={border.input}
          borderLeft={false}
          borderRight={false}
          borderTop={false}
          borderBottom
          borderColor={getInputBorderColor(mode, isLoading)}
          flexDirection="row"
          width="100%"
        >
          <PromptChar mode={mode} isLoading={isLoading} themeColor={mode === "bypass-permissions" ? colors.permission : undefined} />
          <Box flexGrow={1} flexShrink={1} position="relative">
            {/* Placeholder uses absolute positioning so it doesn't push the
                cursor — MultilineInput paints its own cursor at col 0 and
                the placeholder sits behind it in z-order. */}
            {(() => {
              const placeholder =
                commandPlaceholder ??
                (storeText.length === 0
                  ? interruptActive
                    ? "Respond above, or type to override…"
                    : "Message…  (/ for commands)"
                  : null);
              return placeholder ? (
                <Box position="absolute">
                  <Text dimColor>{placeholder}</Text>
                </Box>
              ) : null;
            })()}
            <MultilineInput
              width={inputWidth}
              value={storeText}
              onChange={handleChange}
              onSubmit={handleSubmit}
              ignoreInput={ignoreInput}
              showCursor
              placeholder={undefined}
              maxHeight={sizes.multilineMaxHeight}
              pasteThreshold={sizes.pasteThreshold}
              formatPastePlaceholder={(n: number) => `[Pasted block #${n}]`}
            />
          </Box>
        </Box>

        <PromptHint suppress={storeText.length > 0} loading={interruptActive} mode={mode} composed={storeText.trim().length > 0 && !showCommands} />
      </Box>
    </ComposerPrimitive.Root>
  );
};
