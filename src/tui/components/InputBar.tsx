import React, { useState, useCallback, useRef, useEffect } from "react";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "fs";
import { join } from "path";
import { Box, Text, useInput } from "ink";
import { getLuckyDir } from "@/config/index.js";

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
const CMD_NAMES = COMMANDS.map((c) => c.cmd);

const MAX_VISIBLE = 8;

export const InputBarWithHistory: React.FC<{
  value: string;
  onChange: (v: string) => void;
  onSubmit: (v: string) => void;
  sessionId?: string;
}> = ({ value, onChange, onSubmit, sessionId }) => {
  const historyRef = useRef<string[]>([]);
  const selCmdRef = useRef(0);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [selectedCmd, setSelectedCmd] = useState(0);
  const [cursorRow, setCursorRow] = useState(0);
  const [cursorCol, setCursorCol] = useState(0);
  selCmdRef.current = selectedCmd;

  const valueRef = useRef(value);
  valueRef.current = value;
  const cursorRef = useRef({ row: 0, col: 0 });
  cursorRef.current = { row: cursorRow, col: cursorCol };

  const lines = value.split("\n");
  const isCommand = value.startsWith("/");

  // Derive scroll from cursor — no state, no effect
  const totalLines = lines.length;
  const scrollStart = totalLines <= MAX_VISIBLE ? 0
    : cursorRow < MAX_VISIBLE ? 0
    : Math.min(cursorRow - MAX_VISIBLE + 1, totalLines - MAX_VISIBLE);

  // Clamp cursor for display only — no state update
  const maxRow = Math.max(0, totalLines - 1);
  const displayRow = Math.min(cursorRow, maxRow);
  const displayCol = Math.min(cursorCol, lines[displayRow]?.length ?? 0);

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

  const applyChange = useCallback((newValue: string, r: number, c: number) => {
    onChange(newValue);
    setCursorRow(r);
    setCursorCol(c);
    setHistoryIdx(-1);
    setSelectedCmd(0);
  }, [onChange]);

  const handleSubmit = useCallback((v: string) => {
    const trimmed = v.trim();
    if (trimmed.startsWith("/") && !trimmed.includes(" ") && !CMD_NAMES.includes(trimmed)) {
      const filtered = COMMANDS.filter((c) => c.cmd.startsWith(trimmed));
      if (filtered.length > 0) {
        const idx = Math.min(selCmdRef.current, filtered.length - 1);
        const completed = filtered[idx].cmd + " ";
        onChange(completed);
        setCursorRow(0);
        setCursorCol(completed.length);
        return;
      }
    }
    if (trimmed) {
      historyRef.current.push(trimmed);
      if (historyRef.current.length > 50) historyRef.current.shift();
      appendHistory(trimmed);
    }
    setHistoryIdx(-1);
    setSelectedCmd(0);
    setCursorRow(0);
    setCursorCol(0);
    onSubmit(v);
  }, [onSubmit, onChange]);

  useInput((inputChar, key) => {
    const lns = valueRef.current.split("\n");
    const { row, col } = cursorRef.current;

    // ── Ctrl+C ──
    if (key.ctrl && inputChar === "c") {
      if (valueRef.current.trim()) applyChange("", 0, 0);
      else process.exit(0);
      return;
    }

    // ── Tab completion ──
    if (key.tab && valueRef.current.startsWith("/") && !valueRef.current.includes(" ")) {
      const match = CMD_NAMES.find((c) => c.startsWith(valueRef.current));
      if (match && match !== valueRef.current) applyChange(match + " ", 0, match.length + 1);
      return;
    }

    // ── Ctrl+T: newline (not for /commands) ──
    if (key.ctrl && inputChar === "t" && !isCommand) {
      const line = lns[row] ?? "";
      const newLns = [...lns.slice(0, row), line.slice(0, col), line.slice(col), ...lns.slice(row + 1)];
      applyChange(newLns.join("\n"), row + 1, 0);
      return;
    }

    // ── Enter (no shift): submit ──
    if (key.return && !key.shift) {
      handleSubmit(valueRef.current);
      return;
    }

    // ── Shift+Enter / Alt+Enter: newline ──
    if (key.return && (key.shift || key.meta) && !isCommand) {
      const line = lns[row] ?? "";
      const newLns = [...lns.slice(0, row), line.slice(0, col), line.slice(col), ...lns.slice(row + 1)];
      applyChange(newLns.join("\n"), row + 1, 0);
      return;
    }

    // ── Backspace ──
    if (key.backspace) {
      if (col > 0) {
        const newLns = [...lns];
        newLns[row] = lns[row].slice(0, col - 1) + lns[row].slice(col);
        applyChange(newLns.join("\n"), row, col - 1);
      } else if (row > 0) {
        const prevLen = lns[row - 1].length;
        const newLns = [...lns.slice(0, row - 1), lns[row - 1] + lns[row], ...lns.slice(row + 1)];
        applyChange(newLns.join("\n"), row - 1, prevLen);
      }
      return;
    }

    // ── Delete ──
    if (key.delete) {
      if (col < (lns[row]?.length ?? 0)) {
        const newLns = [...lns];
        newLns[row] = lns[row].slice(0, col) + lns[row].slice(col + 1);
        applyChange(newLns.join("\n"), row, col);
      } else if (row < lns.length - 1) {
        const newLns = [...lns.slice(0, row), lns[row] + lns[row + 1], ...lns.slice(row + 2)];
        applyChange(newLns.join("\n"), row, col);
      }
      return;
    }

    // ── Arrow keys ──
    if (key.leftArrow) {
      if (col > 0) setCursorCol(col - 1);
      else if (row > 0) { setCursorRow(row - 1); setCursorCol(lns[row - 1]?.length ?? 0); }
      return;
    }
    if (key.rightArrow) {
      if (col < (lns[row]?.length ?? 0)) setCursorCol(col + 1);
      else if (row < lns.length - 1) { setCursorRow(row + 1); setCursorCol(0); }
      return;
    }
    if (key.upArrow) {
      if (showDropdown) { setSelectedCmd((i) => Math.max(i - 1, 0)); return; }
      if (row > 0) { setCursorRow(row - 1); setCursorCol(Math.min(col, (lns[row - 1]?.length ?? 0))); }
      else if (lns.length === 1 && historyRef.current.length > 0) {
        const newIdx = historyIdx === -1 ? historyRef.current.length - 1 : Math.max(0, historyIdx - 1);
        setHistoryIdx(newIdx);
        const hv = historyRef.current[newIdx];
        const hl = hv.split("\n");
        onChange(hv);
        setCursorRow(hl.length - 1);
        setCursorCol(hl[hl.length - 1].length);
        setSelectedCmd(0);
      }
      return;
    }
    if (key.downArrow) {
      if (showDropdown) { setSelectedCmd((i) => Math.min(i + 1, filteredCmds.length - 1)); return; }
      if (row < lns.length - 1) { setCursorRow(row + 1); setCursorCol(Math.min(col, (lns[row + 1]?.length ?? 0))); }
      else if (lns.length === 1 && historyIdx !== -1) {
        const newIdx = historyIdx + 1;
        if (newIdx >= historyRef.current.length) { setHistoryIdx(-1); onChange(""); setCursorRow(0); setCursorCol(0); }
        else {
          setHistoryIdx(newIdx);
          const hv = historyRef.current[newIdx];
          const hl = hv.split("\n");
          onChange(hv);
          setCursorRow(hl.length - 1);
          setCursorCol(hl[hl.length - 1].length);
        }
        setSelectedCmd(0);
      }
      return;
    }

    // ── Ctrl+A / Ctrl+E ──
    if (key.ctrl && inputChar === "a") { setCursorCol(0); return; }
    if (key.ctrl && inputChar === "e") { setCursorCol(lns[row]?.length ?? 0); return; }

    // ── Ignore other control / meta keys ──
    if (key.ctrl || key.meta) return;

    // ── Regular character input ──
    if (inputChar && !key.tab) {
      const ch = cleanInput(inputChar);
      if (!ch) return;
      if (ch.includes("\n")) {
        const pasteLines = ch.split("\n");
        const line = lns[row] ?? "";
        const before = line.slice(0, col);
        const after = line.slice(col);
        pasteLines[0] = before + pasteLines[0];
        pasteLines[pasteLines.length - 1] = pasteLines[pasteLines.length - 1] + after;
        const newLns = [...lns.slice(0, row), ...pasteLines, ...lns.slice(row + 1)];
        const newRow = row + pasteLines.length - 1;
        const newCol = pasteLines[pasteLines.length - 1].length - after.length;
        applyChange(newLns.join("\n"), newRow, newCol);
      } else {
        const newLns = [...lns];
        newLns[row] = (lns[row] ?? "").slice(0, col) + ch + (lns[row] ?? "").slice(col);
        applyChange(newLns.join("\n"), row, col + ch.length);
      }
    }
  });

  // ── Render ──

  const visibleLines = lines.slice(scrollStart, scrollStart + MAX_VISIBLE);
  const hasAbove = scrollStart > 0;
  const hasBelow = scrollStart + MAX_VISIBLE < totalLines;
  const cursorInView = displayRow - scrollStart;

  // Build children array directly, flat — no nested flex columns
  const children: React.ReactNode[] = [];

  // Separator
  children.push(
    <Box key="sep" height={1}>
      <Text dimColor>{"─".repeat(120)}</Text>
    </Box>,
  );

  if (!value) {
    // Placeholder
    children.push(
      <Box key="ph" height={1} paddingLeft={1}>
        <Text bold color="cyan">{"\u25B8 "}</Text>
        <Text dimColor>Type message (Ctrl+T=newline, Enter=send) or / for commands...</Text>
      </Box>,
    );
  } else {
    if (hasAbove) {
      children.push(
        <Box key="above" height={1} paddingLeft={1}>
          <Text dimColor>↑ {scrollStart}/{totalLines}</Text>
        </Box>,
      );
    }
    for (let i = 0; i < visibleLines.length; i++) {
      const actualRow = scrollStart + i;
      const isCursorLine = i === cursorInView;
      const line = visibleLines[i] ?? "";
      children.push(
        <Box key={`ln${actualRow}`} height={1} paddingLeft={1}>
          <Text bold color="cyan">{actualRow === 0 ? "\u25B8 " : "  "}</Text>
          {isCursorLine ? (
            <Text>
              <Text>{line.slice(0, displayCol)}</Text>
              <Text backgroundColor="cyan" color="black">{line[displayCol] || " "}</Text>
              <Text>{line.slice(displayCol + 1)}</Text>
            </Text>
          ) : (
            <Text dimColor>{line || " "}</Text>
          )}
        </Box>,
      );
    }
    if (hasBelow) {
      children.push(
        <Box key="below" height={1} paddingLeft={1}>
          <Text dimColor>↓ more</Text>
        </Box>,
      );
    }
  }

  // Dropdown
  if (showDropdown) {
    children.push(
      <Box key="dd" flexDirection="column" paddingLeft={2}>
        {filteredCmds.map((c, i) => (
          <Box key={c.cmd}>
            <Text color={i === selectedCmd ? "cyan" : undefined} bold={i === selectedCmd}>
              {i === selectedCmd ? "\u25B8 " : "  "}{c.cmd}
            </Text>
            <Text dimColor> — {c.desc}</Text>
          </Box>
        ))}
      </Box>,
    );
  }

  // Flat container — no nested flexDirection="column", just children
  return <Box flexDirection="column" flexShrink={0}>{children}</Box>;
};
