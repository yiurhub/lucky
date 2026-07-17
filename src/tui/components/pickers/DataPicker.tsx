import React, { useState, type FC } from "react";
import { Box, Text, useInput } from "ink";
import { closePicker } from "../../stores/picker-store.js";
import { colors, glyphs, spacing } from "../../design/tokens.js";

/** Generic selectable list picker — the shared spine for every picker that
 *  enumerates domain objects (personas, skills, cron jobs, plugins).
 *  Per-item action is the caller's: pass `onSelect` (Enter / 1-9, closes the
 *  picker) and optionally `onToggle` (Space, stays open so the caller can
 *  flip state and refresh the list). Esc closes via closePicker. */
export function DataPicker<T>({
  title,
  items,
  getKey,
  render,
  renderDetail,
  onSelect,
  onToggle,
  empty = "no items",
}: {
  title: string;
  items: readonly T[];
  getKey: (item: T) => string;
  render: (item: T) => string;
  renderDetail?: (item: T) => string;
  onSelect: (item: T) => Promise<unknown> | unknown;
  /** Non-closing secondary action (Space) — for flip-and-refresh flows like
   *  enable/disable. The caller re-renders `items` to reflect the new state. */
  onToggle?: (item: T) => Promise<unknown> | unknown;
  empty?: string;
}): ReturnType<FC> {
  const [idx, setIdx] = useState(0);

  useInput(
    (ch, key) => {
      if (key.escape) { closePicker(); return; }
      if (key.upArrow) { setIdx((i) => Math.max(0, i - 1)); return; }
      if (key.downArrow) { setIdx((i) => Math.min(items.length - 1, i + 1)); return; }
      if (onToggle && ch === " ") {
        const chosen = items[idx];
        if (chosen) void Promise.resolve(onToggle(chosen));
        return;
      }
      if (key.return) {
        const chosen = items[idx];
        if (chosen) void Promise.resolve(onSelect(chosen)).finally(closePicker);
        return;
      }
      if (ch && ch >= "1" && ch <= "9") {
        const n = Number(ch) - 1;
        if (n < items.length) {
          const chosen = items[n];
          void Promise.resolve(onSelect(chosen)).finally(closePicker);
        }
      }
    },
    { isActive: true },
  );

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={colors.brand} paddingX={1} marginY={spacing.sectionGap}>
      <Box>
        <Text bold>{title}</Text>
        <Box flexGrow={1} />
        <Text dimColor>{`↑/↓ · 1-9 · Enter${onToggle ? " · Space(toggle)" : ""} · Esc`}</Text>
      </Box>
      {items.length === 0 ? (
        <Text dimColor>  {empty}</Text>
      ) : (
        items.map((item, i) => (
          <Box key={getKey(item)} flexDirection="column">
            <Text color={i === idx ? colors.brand : undefined} bold={i === idx}>
              {i === idx ? `${glyphs.select} ` : "  "}[{i + 1}] {render(item)}
            </Text>
            {renderDetail && (
              <Box marginLeft={4}>
                <Text dimColor>{renderDetail(item)}</Text>
              </Box>
            )}
          </Box>
        ))
      )}
    </Box>
  );
}
