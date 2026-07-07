import React, { useState, useEffect, useRef, type FC } from "react";
import { Box, Text, useInput } from "ink";
import { ComposerPrimitive, useAui, useAuiState } from "@assistant-ui/react-ink";
import { MultilineInput } from "ink-prompt";
import { existsSync, readFileSync, appendFileSync, mkdirSync } from "fs";
import { join } from "path";
import { getLuckyDir } from "@/config/index.js";
import { colors, border, sizes } from "../design/tokens.js";
import { useInterruptActive } from "./InterruptProvider.js";
import { getCommands } from "../hooks/use-command-handler.js";

export const InputArea: FC<{ sessionId: string }> = ({ sessionId }) => {
  const aui = useAui();
  const storeText = useAuiState((s) => s.composer.text);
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
  const query = showCommands ? storeText.slice(1).toLowerCase() : "";
  const matches = showCommands ? getCommands().filter((s) => s.toLowerCase().includes(query)) : [];
  const idx = Math.min(sel, Math.max(0, matches.length - 1));
  const commandActive = matches.length > 0;

  useInput(
    (_, key) => {
      if (commandActive) {
        if (key.upArrow) setSel((s) => Math.max(0, s - 1));
        else if (key.downArrow) setSel((s) => Math.min(matches.length - 1, s + 1));
        else if (key.tab) aui.composer().setText(matches[idx]);
        else if (key.return) {
          submittingRef.current = true;
          aui.composer().setText(matches[idx]);
          aui.composer().send();
          setTimeout(() => { submittingRef.current = false; }, 0);
        }
        return;
      }
      if (!key.upArrow && !key.downArrow) return;
      if (history.length === 0) return;
      let nextIdx: number;
      if (key.upArrow) nextIdx = Math.min(histIdx + 1, history.length - 1);
      else nextIdx = Math.max(histIdx - 1, -1);
      setHistIdx(nextIdx);
      aui.composer().setText(nextIdx >= 0 ? history[nextIdx] : "");
    },
    { isActive: !interruptActive },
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
    return commandActive ? (key.upArrow || key.downArrow || key.tab || key.return) : (history.length > 0 && (key.upArrow || key.downArrow));
  };

  return (
    <ComposerPrimitive.Root>
      <Box flexDirection="column">
        <Box
          borderStyle={border.input}
          borderLeft={false}
          borderRight={false}
          borderDimColor
          flexDirection="row"
          paddingLeft={1}
          paddingRight={1}
          width="100%"
        >
          <Text color={colors.bright}>{"❯"}</Text>
          <Box paddingLeft={1} paddingRight={1} width="100%">
            {interruptActive ? (
              <Text dimColor>{"Waiting for your response above..."}</Text>
            ) : (
              <MultilineInput
                value={storeText}
                onChange={handleChange}
                onSubmit={handleSubmit}
                ignoreInput={ignoreInput}
                showCursor
                placeholder="Type message (Enter=send, Shift+Enter=newline) or / for commands..."
                maxHeight={sizes.multilineMaxHeight}
                pasteThreshold={sizes.pasteThreshold}
                formatPastePlaceholder={(n: number) => `[Pasted block #${n}]`}
              />
            )}
          </Box>
        </Box>

        {matches.length > 0 && (
          <Box flexDirection="column" paddingLeft={2} paddingRight={2}>
            {matches.map((cmd, i) => (
              <Box key={cmd} paddingX={1}>
                <Text color={i === idx ? colors.command.active : undefined} dimColor={i !== idx} inverse={i === idx}>
                  {cmd}
                </Text>
              </Box>
            ))}
          </Box>
        )}
      </Box>
    </ComposerPrimitive.Root>
  );
};
