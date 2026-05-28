import React, { useState, useCallback, useRef } from "react";
import { Box, Text, useInput } from "ink";
import TextInput from "ink-text-input";

const COMMANDS = [
  { cmd: "/persona", desc: "list / switch persona" },
  { cmd: "/memory", desc: "search / add / list memories" },
  { cmd: "/task", desc: "list / stats tasks" },
  { cmd: "/file", desc: "list / read workspace files" },
  { cmd: "/search", desc: "search files & memories" },
  { cmd: "/skill", desc: "list installed skills" },
  { cmd: "/cron", desc: "list cron jobs" },
  { cmd: "/config", desc: "view configuration" },
  { cmd: "/model", desc: "show current model" },
  { cmd: "/help", desc: "show all commands" },
  { cmd: "/quit", desc: "exit LUCKY" },
];

const CMD_NAMES = COMMANDS.map(c => c.cmd);

export const InputBarWithHistory: React.FC<{
  value: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
}> = ({ value, onChange, onSubmit }) => {
  const historyRef = useRef<string[]>([]);
  const skipSubmitRef = useRef(false);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [selectedCmd, setSelectedCmd] = useState(0);
  const [inputKey, setInputKey] = useState(0);

  const partial = value.split(" ")[0];
  // Only show dropdown when typing a partial command, not when fully typed (has space after)
  const showDropdown = value.startsWith("/") && !value.includes(" ") && partial.length < 12;
  const filteredCmds = showDropdown
    ? COMMANDS.filter(c => c.cmd.startsWith(partial))
    : [];

  useInput((inputChar, key) => {
    // Up arrow — history
    if (key.upArrow && historyRef.current.length > 0) {
      const newIdx = historyIdx === -1
        ? historyRef.current.length - 1
        : Math.max(0, historyIdx - 1);
      setHistoryIdx(newIdx);
      onChange(historyRef.current[newIdx]);
      setInputKey(k => k + 1);
    }
    // Down arrow — history
    if (key.downArrow && historyRef.current.length > 0) {
      if (historyIdx === -1) return;
      const newIdx = historyIdx + 1;
      if (newIdx >= historyRef.current.length) {
        setHistoryIdx(-1);
        onChange("");
      } else {
        setHistoryIdx(newIdx);
        onChange(historyRef.current[newIdx]);
      }
      setInputKey(k => k + 1);
    }
    // Down arrow in dropdown
    if (key.downArrow && showDropdown) {
      setSelectedCmd(i => Math.min(i + 1, filteredCmds.length - 1));
    }
    // Up arrow in dropdown
    if (key.upArrow && showDropdown) {
      setSelectedCmd(i => Math.max(i - 1, 0));
    }
    // Enter on dropdown item — complete command, don't submit
    if (key.return && showDropdown) {
      onChange(filteredCmds[selectedCmd].cmd + " ");
      setInputKey(k => k + 1);
      setSelectedCmd(0);
      skipSubmitRef.current = true;
      return;
    }
    // Tab — autocomplete
    if (key.tab && value.startsWith("/")) {
      const partial = value.split(" ")[0];
      const match = CMD_NAMES.find(c => c.startsWith(partial));
      if (match && match !== partial) {
        onChange(match + " ");
        setInputKey(k => k + 1);
      }
    }
  });

  const handleSubmit = useCallback((v: string) => {
    if (skipSubmitRef.current) {
      skipSubmitRef.current = false;
      return;
    }
    if (v.trim()) {
      historyRef.current.push(v.trim());
      if (historyRef.current.length > 50) historyRef.current.shift();
    }
    setHistoryIdx(-1);
    setSelectedCmd(0);
    onSubmit(v);
  }, [onSubmit]);

  return (
    <Box flexDirection="column">
      {/* Command dropdown */}
      {showDropdown && (
        <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1} marginBottom={0}>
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

      {/* Input */}
      <Box borderStyle="single" paddingX={1} marginTop={0}>
        <Text bold color="cyan">{"\u25B8"} </Text>
        <TextInput
          key={inputKey}
          value={value}
          onChange={(v: string) => {
            onChange(v);
            setHistoryIdx(-1);
            setSelectedCmd(0);
          }}
          onSubmit={handleSubmit}
          placeholder="Type message or / for commands..."
        />
        {historyRef.current.length > 0 && (
          <Text dimColor> ({historyRef.current.length})</Text>
        )}
      </Box>

      <Box marginTop={1}>
        <Text dimColor>{"\u2191\u2193"} history | Tab complete | {"\u21B5"} send | / commands</Text>
      </Box>
    </Box>
  );
};
