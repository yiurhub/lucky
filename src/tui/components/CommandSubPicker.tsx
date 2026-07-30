import React, { useEffect, useState, type FC } from "react";
import { Box, Text, useInput } from "ink";
import { getCommandDefs, type CommandDef } from "@/tui/commands/registry.js";
import { closePicker } from "@/tui/stores/picker-store.js";
import { useCommandHandler } from "@/tui/hooks/use-command-handler.js";
import { colors, glyphs, spacing } from "@/tui/design/tokens.js";

/** Generic picker for multi-level slash commands (/plugin, /cron,
 *  /persona, /memory, /file, /skill). Opens via the parent slash
 *  command, lists the subcommands, and runs the selected one through
 *  the parent's handler. Same picker pattern as ModelPicker /
 *  ModePicker / TasksPanel / AgentsPanel — Esc closes via closePicker.
 *
 *  The `onRun` prop receives the composed command string and runs it
 *  through the same handleCommand that the slash command uses; we
 *  don't reimplement subcommand logic here, just dispatch. */
function findParent(name: string): CommandDef | undefined {
  return getCommandDefs().find((d) => d.subcommands && d.name === name);
}

export const CommandSubPicker: FC<{ parentName: string; onRun: (cmd: string) => Promise<{ handled: boolean; result?: string }> }> = ({ parentName, onRun }) => {
  const [def, setDef] = useState<CommandDef | undefined>(() => findParent(parentName));
  useEffect(() => { setDef(findParent(parentName)); }, [parentName]);
  const subs = def?.subcommands ?? [];
  const [idx, setIdx] = useState(0);

  useInput((ch, key) => {
    if (!def) return;
    if (key.escape) { closePicker(); return; }
    if (key.upArrow) { setIdx((i) => Math.max(0, i - 1)); return; }
    if (key.downArrow) { setIdx((i) => Math.min(subs.length - 1, i + 1)); return; }
    if (key.return) { void runSub(def, subs[idx], onRun); return; }
    if (ch >= "1" && ch <= "9") {
      const n = Number(ch) - 1;
      if (n < subs.length) void runSub(def, subs[n], onRun);
    }
  }, { isActive: true });

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={colors.brand} paddingX={1} marginY={spacing.sectionGap}>
      <Box>
        <Text bold>{def?.name ?? parentName}</Text>
        <Box flexGrow={1} />
        <Text dimColor>↑/↓ · 1-9 · Enter · Esc</Text>
      </Box>
      {subs.length === 0 ? (
        <Text dimColor>  no subcommands</Text>
      ) : (
        subs.map((s: any, i: number) => (
          <Box key={s.name} flexDirection="column">
            <Box>
              <Text color={i === idx ? colors.brand : undefined} bold={i === idx}>
                {i === idx ? `${glyphs.select} ` : "  "}[{i + 1}] {s.name}
                {s.args ? ` ${s.args}` : ""}
              </Text>
            </Box>
            <Box marginLeft={4}>
              <Text dimColor>{s.description}</Text>
            </Box>
          </Box>
        ))
      )}
    </Box>
  );
};

async function runSub(
  parent: CommandDef,
  sub: { name: string; args?: string },
  onRun: (cmd: string) => Promise<{ handled: boolean; result?: string }>,
): Promise<void> {
  const cmd = sub.args
    ? `/${parent.name.slice(1)} ${sub.name} ${sub.args}`
    : `/${parent.name.slice(1)} ${sub.name}`;
  await onRun(cmd);
  closePicker();
}
