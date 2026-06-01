import React, { useCallback, useRef, useEffect } from "react";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "fs";
import { join } from "path";
import { Box, Text, useInput } from "ink";
import { MultilineInput } from "ink-prompt";
import { getLuckyDir } from "@/config/index.js";

export const InputBarWithHistory: React.FC<{
  onSubmit: (v: string) => void;
  sessionId?: string;
  onNewSession?: () => void;
  onToggleThinking?: () => void;
}> = React.memo(({ onSubmit, sessionId, onNewSession, onToggleThinking }) => {
  const historyRef = useRef<string[]>([]);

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
  }, [sid]);

  function appendHistory(input: string) {
    const file = join(getLuckyDir(), "sessions", sid, "history.jsonl");
    try {
      const dir = join(getLuckyDir(), "sessions", sid);
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      appendFileSync(file, JSON.stringify({ input, timestamp: Date.now() }) + "\n");
    } catch {}
  }

  const wrappedSubmit = useCallback((v: string) => {
    const trimmed = v.trim();
    if (trimmed && !trimmed.startsWith("/")) {
      historyRef.current.push(trimmed);
      if (historyRef.current.length > 50) historyRef.current.shift();
      appendHistory(trimmed);
    }
    onSubmit(v);
  }, [onSubmit]);

  useInput((inputChar, key) => {
    if (key.ctrl && inputChar === "c") { process.exit(0); }
    if (key.ctrl && inputChar === "n") { onNewSession?.(); return; }
    if (key.ctrl && inputChar === "o") { onToggleThinking?.(); return; }
  });

  return (
    <Box flexDirection="column" minHeight={3}>
      <Box borderStyle="single" borderLeft={false} borderRight={false} borderDimColor>
        <Box flexDirection="row">
          <Text color="whiteBright">{"\u2771 "}</Text>
          <MultilineInput
            onSubmit={wrappedSubmit}
            placeholder="Type message (Enter=send, Shift/Ctrl-J=newline) or / for commands..."
            maxHeight={5}
            pasteThreshold={200}
            formatPastePlaceholder={(n) => `[Pasted block #${n}]`}
          />
        </Box>
      </Box>
    </Box>
  );
});
