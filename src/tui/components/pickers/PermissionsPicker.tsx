import React, { useState, type FC } from "react";
import { Box, Text, useInput } from "ink";
import { loadPermissions, writePermissions } from "@/agents/permissions.js";
import { closePicker } from "../../picker-store.js";
import { getModeSnapshot } from "../../mode-store.js";
import { colors, glyphs, spacing } from "../../design/tokens.js";

const LAYERS = ["session", "project", "local", "user", "policy"] as const;

interface FlatRule {
  layer: (typeof LAYERS)[number];
  index: number;
  toolName: string;
  ruleContent?: string;
  behavior: "allow" | "deny";
}

const label = (r: { toolName: string; ruleContent?: string }): string => `${r.toolName}${r.ruleContent ? `:${r.ruleContent}` : ""}`;

/** Snapshot every permission rule into a flat, cursor-addressable list.
 *  Read fresh from the store each render so a delete + writePermissions is
 *  reflected immediately without a separate reload round-trip. */
function snapshot(): FlatRule[] {
  const perm = loadPermissions();
  const out: FlatRule[] = [];
  for (const layer of LAYERS) {
    for (const [i, r] of perm[layer].entries()) {
      out.push({ layer, index: i, toolName: r.toolName, ruleContent: r.ruleContent, behavior: r.behavior });
    }
  }
  return out;
}

/** `/permissions` picker — browse allow/deny rules across the five layers
 *  and delete the focused one with `d`. Adding is via `/permissions add …`
 *  (kept out of the picker to avoid an inline text-input surface). Display
 *  groups by session → policy for readability; evaluation is deny-wins
 *  (any layer) then first-allow by policy > user > project > local > session. */
export const PermissionsPicker: FC = () => {
  const [rules, setRules] = useState<FlatRule[]>(() => snapshot());
  const [idx, setIdx] = useState(0);
  const [flash, setFlash] = useState<string | null>(null);
  const mode = getModeSnapshot();

  useInput(
    (ch, key) => {
      if (key.escape) { closePicker(); return; }
      if (!rules.length) return;
      if (key.upArrow) { setIdx((i) => (i - 1 + rules.length) % rules.length); return; }
      if (key.downArrow) { setIdx((i) => (i + 1) % rules.length); return; }
      if (ch === "d" || ch === "D") {
        const r = rules[idx];
        const next = { ...loadPermissions() };
        next[r.layer] = next[r.layer].filter((_, i) => i !== r.index);
        writePermissions(next);
        const upd = snapshot();
        setRules(upd);
        setIdx((i) => Math.min(i, Math.max(0, upd.length - 1)));
        setFlash(`removed [${r.layer}:${r.index}] ${label(r)}`);
      }
    },
    { isActive: true },
  );

  // Running cursor across the grouped render so the highlighted row matches
  // the flat `idx` regardless of how layers split.
  let cursor = -1;

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={colors.brand} paddingX={1} marginY={spacing.sectionGap}>
      <Box justifyContent="space-between">
        <Text bold>Permission rules</Text>
        <Text dimColor>mode: </Text>
        <Text color={mode === "bypass-permissions" ? colors.warn : colors.brand} bold>{mode}</Text>
      </Box>
      <Text dimColor>deny 任意层生效 · allow 优先级 policy &gt; user &gt; project &gt; local &gt; session</Text>

      {rules.length === 0 ? (
        <Box marginTop={1}>
          <Text dimColor>No rules. Every approval-gated tool (bash/write/update) prompts; read-only tools never do.</Text>
        </Box>
      ) : (
        LAYERS.map((layer) => {
          const layerRules = rules.filter((r) => r.layer === layer);
          if (!layerRules.length) return null;
          return (
            <Box key={layer} flexDirection="column" marginTop={1}>
              <Text color={colors.info} bold>{layer}</Text>
              {layerRules.map((r) => {
                cursor += 1;
                const active = cursor === idx;
                const deny = r.behavior === "deny";
                return (
                  <Box key={`${r.layer}:${r.index}`} marginLeft={2}>
                    <Text color={active ? colors.brand : undefined} bold={active}>
                      {active ? `${glyphs.select} ` : "  "}{deny ? "✗" : "✓"} {label(r)}
                    </Text>
                    <Text dimColor> [{r.layer}:{r.index}]</Text>
                  </Box>
                );
              })}
            </Box>
          );
        })
      )}

      <Box marginTop={spacing.sectionGap}>
        {flash ? (
          <Text color={colors.ok}>{flash}</Text>
        ) : (
          <Text dimColor>↑/↓ move · d delete · add via `/permissions add &lt;toolName&gt;[:ruleContent] [allow|deny] [layer]` · Esc close</Text>
        )}
      </Box>
    </Box>
  );
};
