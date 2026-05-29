import React, { useState, useCallback, useRef, useEffect } from "react";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "fs";
import { join } from "path";
import { Box, Text, useInput } from "ink";
import TextInput from "ink-text-input";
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
const CMD_NAMES = COMMANDS.map(c => c.cmd);

export const InputBarWithHistory: React.FC<{
  value: string; onChange: (v: string) => void; onSubmit: (v: string) => void; sessionId?: string;
}> = ({ value, onChange, onSubmit, sessionId }) => {
  const historyRef = useRef<string[]>([]);
  const skipSubmitRef = useRef(false);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [selectedCmd, setSelectedCmd] = useState(0);
  const [inputKey, setInputKey] = useState(0);
  const bumpKey = () => setInputKey(k => k + 1);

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

  useInput((inputChar, key) => {
    // Block ctrl keys from reaching TextInput (handled by App.tsx)
    if (key.ctrl) return;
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
    if (key.downArrow && showDropdown) setSelectedCmd(i => Math.min(i + 1, filteredCmds.length - 1));
    if (key.upArrow && showDropdown) setSelectedCmd(i => Math.max(i - 1, 0));
    if (key.return && showDropdown) {
      onChange(filteredCmds[selectedCmd].cmd + " ");
      setSelectedCmd(0); skipSubmitRef.current = true; bumpKey();
    }
    if (key.tab && value.startsWith("/")) {
      const partial2 = value.split(" ")[0];
      const match = CMD_NAMES.find(c => c.startsWith(partial2));
      if (match && match !== partial2) { onChange(match + " "); bumpKey(); }
    }
  });

  const handleSubmit = useCallback((v: string) => {
    if (skipSubmitRef.current) { skipSubmitRef.current = false; return; }
    if (v.trim()) { historyRef.current.push(v.trim()); if (historyRef.current.length > 50) historyRef.current.shift(); appendHistory(v.trim()); }
    setHistoryIdx(-1); setSelectedCmd(0); onSubmit(v);
  }, [onSubmit]);

  return (
    <Box flexDirection="column">
      <Box flexDirection="column" minHeight={showDropdown ? undefined : 0} borderStyle={showDropdown ? "round" : undefined} borderColor="cyan" paddingX={1} marginBottom={0}>
        {showDropdown && filteredCmds.map((c, i) => (
          <Box key={c.cmd}>
            <Text color={i === selectedCmd ? "cyan" : undefined} bold={i === selectedCmd}>
              {i === selectedCmd ? "\u25B8 " : "  "}{c.cmd}
            </Text>
            <Text dimColor> — {c.desc}</Text>
          </Box>
        ))}
      </Box>
      <Box borderStyle="single" paddingX={1}>
        <Text bold color="cyan">{"\u25B8"} </Text>
        <TextInput key={inputKey} value={value}
          onChange={(v: string) => { onChange(v); setHistoryIdx(-1); setSelectedCmd(0); }}
          onSubmit={handleSubmit}
          placeholder="Type message or / for commands..."
        />
      </Box>
    </Box>
  );
};
