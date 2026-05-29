import React, { useState, useCallback, useRef, useEffect } from "react";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "fs";
import { join } from "path";
import { Box, Text, useInput } from "ink";
import TextInput from "ink-text-input";
import { getLuckyDir } from "@/config/index.js";

// Strip only chars that would garble terminal output, but keep \t (tab),
// \r (CR), \n (LF) which ink-text-input needs internally.
const cleanInput = (v: string) => v.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");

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
const CMD_NAMES = COMMANDS.map(c => c.cmd);

export const InputBarWithHistory: React.FC<{
  value: string; onChange: (v: string) => void; onSubmit: (v: string) => void; sessionId?: string;
}> = ({ value, onChange, onSubmit, sessionId }) => {
  const historyRef = useRef<string[]>([]);
  const selCmdRef = useRef(0);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [selectedCmd, setSelectedCmd] = useState(0);
  const [inputKey, setInputKey] = useState(0);
  const bumpKey = () => setInputKey(k => k + 1);

  // Keep ref in sync so handleSubmit can read the dropdown selection
  selCmdRef.current = selectedCmd;

  const sid = sessionId || "main";
  useEffect(() => {
    const file = join(getLuckyDir(), "sessions", sid, "history.jsonl");
    try {
      if (existsSync(file)) {
        historyRef.current = readFileSync(file, "utf-8").split("\n").filter(Boolean).map((line: string) => {
          try { return JSON.parse(line).input; } catch { return line; }
        });
      } else { historyRef.current = []; }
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
  const filteredCmds = showDropdown ? COMMANDS.filter(c => c.cmd.startsWith(partial)) : [];

  const valueRef = useRef(value);
  valueRef.current = value;

  useInput((inputChar, key) => {
    // Ctrl+C: clear input if not empty, else quit
    if (key.ctrl && inputChar === "c") {
      if (valueRef.current.trim()) {
        onChange("");
        bumpKey();
        setHistoryIdx(-1);
        setSelectedCmd(0);
      } else { process.exit(0); }
      return;
    }
    // Other ctrl keys (Ctrl+N, Ctrl+O etc.) — don't input characters
    if (key.ctrl) return;
    // Tab completion (works with or without dropdown)
    if (key.tab && value.startsWith("/") && !value.includes(" ")) {
      const partial2 = value.split(" ")[0];
      const match = CMD_NAMES.find(c => c.startsWith(partial2));
      if (match && match !== partial2) { onChange(match + " "); bumpKey(); }
      return;
    }
    // Dropdown: only arrow navigation. Enter goes to TextInput → handleSubmit.
    if (showDropdown) {
      if (key.downArrow) { setSelectedCmd(i => Math.min(i + 1, filteredCmds.length - 1)); return; }
      if (key.upArrow) { setSelectedCmd(i => Math.max(i - 1, 0)); return; }
      // Don't intercept Enter or other keys — let TextInput handle them
    }
    // History navigation (only when dropdown is closed)
    if (key.upArrow && historyRef.current.length > 0) {
      const newIdx = historyIdx === -1 ? historyRef.current.length - 1 : Math.max(0, historyIdx - 1);
      setHistoryIdx(newIdx); onChange(historyRef.current[newIdx]); bumpKey();
    }
    if (key.downArrow && historyRef.current.length > 0) {
      if (historyIdx === -1) return;
      const newIdx = historyIdx + 1;
      if (newIdx >= historyRef.current.length) { setHistoryIdx(-1); onChange(""); bumpKey(); }
      else { setHistoryIdx(newIdx); onChange(historyRef.current[newIdx]); bumpKey(); }
    }
  });

  const handleSubmit = useCallback((v: string) => {
    const trimmed = v.trim();
    // Auto-complete partial "/prefix" to the dropdown-selected command
    if (trimmed.startsWith("/") && !trimmed.includes(" ") && !CMD_NAMES.includes(trimmed)) {
      const filtered = COMMANDS.filter(c => c.cmd.startsWith(trimmed));
      if (filtered.length > 0) {
        const idx = Math.min(selCmdRef.current, filtered.length - 1);
        onChange(filtered[idx].cmd + " "); bumpKey();
        return;
      }
      // No matching command — fall through to submit (will show "Unknown" error)
    }
    if (trimmed) { historyRef.current.push(trimmed); if (historyRef.current.length > 50) historyRef.current.shift(); appendHistory(trimmed); }
    setHistoryIdx(-1); setSelectedCmd(0); onSubmit(v);
  }, [onSubmit, onChange]);

  return (
    <Box flexDirection="column">
      <Box borderStyle="single" paddingX={1}>
        <Text bold color="cyan">{"\u25B8"} </Text>
        <TextInput key={inputKey} value={value}
          onChange={(v: string) => {
            onChange(cleanInput(v)); setHistoryIdx(-1); setSelectedCmd(0);
          }}
          onSubmit={handleSubmit}
          placeholder="Type message or / for commands..."
        />
      </Box>
      {showDropdown && (
        <Box flexDirection="column" paddingX={2} marginBottom={0}>
          {filteredCmds.map((c, i) => (
            <Box key={c.cmd}>
              <Text color={i === selectedCmd ? "cyan" : undefined} bold={i === selectedCmd}>
                {i === selectedCmd ? "\u25B8 " : "  "}{c.cmd}
              </Text>
              <Text dimColor> — {c.desc}</Text>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
};
