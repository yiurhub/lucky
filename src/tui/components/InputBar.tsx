import React, { useState, useCallback, useRef, useEffect } from "react";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "fs";
import { join } from "path";
import { Box, Text, useInput } from "ink";
import { MultilineInput } from "ink-prompt";
import { getLuckyDir } from "@/config/index.js";

const COMMANDS = [
  { cmd: "/persona", desc: "list / switch persona" },
  { cmd: "/memory", desc: "search / add / list memory" },
  { cmd: "/task", desc: "list / stats tasks" },
  { cmd: "/file", desc: "list / read workspace files" },
  { cmd: "/search", desc: "search files & memory" },
  { cmd: "/skill", desc: "list installed skills" },
  { cmd: "/cron", desc: "list cron jobs" },
  { cmd: "/config", desc: "view configuration" },
  { cmd: "/model", desc: "show current model" },
  { cmd: "/new", desc: "create new session" },
  { cmd: "/session", desc: "switch session by id" },
  { cmd: "/help", desc: "show all commands" },
  { cmd: "/quit", desc: "exit LUCKY" },
];
const CMD_NAMES = COMMANDS.map((c) => c.cmd);

export const InputBarWithHistory: React.FC<{
  value: string;
  onChange: (v: string) => void;
  onSubmit: (v: string) => void;
  sessionId?: string;
  onNewSession?: () => void;
  onToggleThinking?: () => void;
}> = React.memo(({ value, onChange, onSubmit, sessionId, onNewSession, onToggleThinking }) => {
  const historyRef = useRef<string[]>([]);
  const selCmdRef = useRef(0);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [selectedCmd, setSelectedCmd] = useState(0);
  selCmdRef.current = selectedCmd;

  const valueRef = useRef(value);
  valueRef.current = value;

  const sid = sessionId || "main";
  useEffect(() => {
    const file = join(getLuckyDir(), "sessions", sid, "history.jsonl");
    try {
      if (existsSync(file)) {
        historyRef.current = readFileSync(file, "utf-8")
          .split("\n").filter(Boolean)
          .map((l) => { try { return JSON.parse(l).input; } catch { return l; } });
      } else historyRef.current = [];
    } catch { historyRef.current = []; }
    setHistoryIdx(-1);
  }, [sid]);

  function appendHistory(input: string) {
    const file = join(getLuckyDir(), "sessions", sid, "history.jsonl");
    try {
      const dir = join(getLuckyDir(), "sessions", sid);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      appendFileSync(file, JSON.stringify({ input, timestamp: Date.now() }) + "\n");
    } catch {}
  }

  const partial = value.split(" ")[0];
  const showDropdown = value.startsWith("/") && !value.includes(" ") && partial.length < 12;
  const filteredCmds = showDropdown ? COMMANDS.filter((c) => c.cmd.startsWith(partial)) : [];

  const wrappedSubmit = useCallback((v: string) => {
    const trimmed = v.trim();
    if (trimmed.startsWith("/") && !trimmed.includes(" ") && !CMD_NAMES.includes(trimmed)) {
      const filtered = COMMANDS.filter((c) => c.cmd.startsWith(trimmed));
      if (filtered.length > 0) {
        onChange(filtered[Math.min(selCmdRef.current, filtered.length - 1)].cmd + " ");
        return;
      }
    }
    if (trimmed && !trimmed.startsWith("/")) {
      historyRef.current.push(trimmed);
      if (historyRef.current.length > 50) historyRef.current.shift();
      appendHistory(trimmed);
    }
    setHistoryIdx(-1);
    setSelectedCmd(0);
    onSubmit(v);
  }, [onSubmit, onChange]);

  // Global keys: Ctrl+C, Tab completion, Ctrl+N/O
  useInput((inputChar, key) => {
    if (key.ctrl && inputChar === "c") {
      if (valueRef.current.trim()) onChange("");
      else process.exit(0);
      return;
    }
    if (key.ctrl && inputChar === "n") { onNewSession?.(); return; }
    if (key.ctrl && inputChar === "o") { onToggleThinking?.(); return; }
    if (key.tab && valueRef.current.startsWith("/") && !valueRef.current.includes(" ")) {
      const match = CMD_NAMES.find((c) => c.startsWith(valueRef.current));
      if (match && match !== valueRef.current) onChange(match + " ");
      return;
    }
    if (showDropdown) {
      if (key.downArrow) { setSelectedCmd((i) => Math.min(i + 1, filteredCmds.length - 1)); return; }
      if (key.upArrow) { setSelectedCmd((i) => Math.max(i - 1, 0)); return; }
    }
  });

  // History via arrow keys at buffer boundary (skip when dropdown is open)
  const onBoundaryArrow = useCallback((dir: string) => {
    if (showDropdown) return;
    if (dir === "up" && historyRef.current.length > 0) {
      const newIdx = historyIdx === -1 ? historyRef.current.length - 1 : Math.max(0, historyIdx - 1);
      setHistoryIdx(newIdx);
      onChange(historyRef.current[newIdx]);
    }
    if (dir === "down" && historyIdx !== -1) {
      const newIdx = historyIdx + 1;
      if (newIdx >= historyRef.current.length) {
        setHistoryIdx(-1);
        onChange("");
      } else {
        setHistoryIdx(newIdx);
        onChange(historyRef.current[newIdx]);
      }
    }
  }, [historyIdx, showDropdown]);

  return (
    <Box flexDirection="column" minHeight={3}>
      <Box borderStyle="single" borderLeft={false} borderRight={false} borderDimColor>
        <Box flexDirection="row">
          <Text color="cyan">{"\u2771 "}</Text>
          <MultilineInput
            value={value}
            onChange={onChange}
            onSubmit={wrappedSubmit}
            placeholder="Type message (Enter=send, Shift/Ctrl-J=newline) or / for commands..."
            maxHeight={5}
            onBoundaryArrow={onBoundaryArrow}
          />
        </Box>
      </Box>

      {showDropdown && (
        <Box flexDirection="column">
          {filteredCmds.map((c, i) => (
            <Box key={c.cmd}>
              <Text color={i === selectedCmd ? "cyan" : undefined} bold={i === selectedCmd}>
                {i === selectedCmd ? "\u25B8 " : "  "}
                {c.cmd}
              </Text>
              <Text dimColor> — {c.desc}</Text>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
});
