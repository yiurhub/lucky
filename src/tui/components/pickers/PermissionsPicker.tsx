// `/permissions` TUI picker — Claude Code parity.
//
// CC TUI (`Claude-Code/src/components/permissions/rules/PermissionRuleList.tsx`,
// 1179 lines) splits the surface into 5 tabs (recent/allow/ask/deny/workspace).
// lucky ships 3 (allow/ask/deny) — `workspace` needs an additionalDirectories
// backend story (out of scope) and `recent` needs a denials ledger (out of
// scope). The picker is also the only surface that adds a rule by hand; CC
// derives rules from runtime approval interactions (`accept-always` →
// `applyPermissionUpdate({addRules, destination})`), but lucky keeps the
// `/permissions add <spec> [behavior] [layer]` line-command and exposes a
// picker add form that takes the same `<spec> [behavior] [layer]` shape so
// both entry points are interchangeable.
//
// State machine:
//   list       — tab-by-tab rule browse. ↑/↓ moves within the active tab;
//                1/2/3 (or [/]) switch tabs; a opens the add form; d opens
//                the delete confirm for the focused rule; Esc closes.
//   add        — single SelectList (allowCustom=true) takes the full
//                `<spec> [behavior] [layer]` line in one go. On submit the
//                string is parsed the same way the line command does it.
//   details    — single SelectList (Yes/No) confirms a delete for the
//                focused rule. CC's RuleDetails pattern: a real two-step
//                confirmation so a stray `d` on a misspelled tab never
//                wipes a rule.
//
// Persistence: every mutation goes through `applyPermissionUpdates` (the
// `addRules` / `removeRules` PermissionUpdate union, mirrored from CC) so
// the picker write path matches what the runtime approval gate produces.
// value-based match replaces the previous index-based `remove`, so a row
// deletion is stable across list mutations (see `deleteByValue`).

import React, { useState, type FC } from "react";
import { Box, Text, useInput } from "ink";
import { SelectList } from "@/tui/components/design-system/SelectList.js";
import {
  loadPermissions,
  applyPermissionUpdates,
  type PermissionBehavior,
  type PermissionUpdate,
} from "@/utils/permissions/index.js";
import { closePicker } from "@/tui/stores/picker-store.js";
import { getModeSnapshot } from "@/tui/stores/mode-store.js";
import { colors, glyphs, spacing } from "@/tui/design/tokens.js";

const LAYERS = ["session", "project", "local", "user", "policy"] as const;
type Layer = (typeof LAYERS)[number];
const isLayer = (s: string | undefined): s is Layer =>
  !!s && (LAYERS as readonly string[]).includes(s);
const DESTINATIONS: Layer[] = ["local", "project", "user"];

type Tab = "allow" | "ask" | "deny";
type Sub = "list" | "add" | "details";
const TABS: { key: Tab; keyChar: string; label: string }[] = [
  { key: "allow", keyChar: "1", label: "Allow" },
  { key: "ask", keyChar: "2", label: "Ask" },
  { key: "deny", keyChar: "3", label: "Deny" },
];

interface FlatRule {
  layer: Layer;
  index: number;
  toolName: string;
  ruleContent?: string;
  behavior: "allow" | "deny" | "ask";
}
const ruleLabel = (r: { toolName: string; ruleContent?: string }): string =>
  `${r.toolName}${r.ruleContent ? `:${r.ruleContent}` : ""}`;

function snapshot(): FlatRule[] {
  const perm = loadPermissions();
  const out: FlatRule[] = [];
  for (const layer of LAYERS) {
    perm[layer].forEach((r, i) =>
      out.push({ layer, index: i, toolName: r.toolName, ruleContent: r.ruleContent, behavior: r.behavior }),
    );
  }
  return out;
}

/** Parse the add-form input. Mirrors `commands/permissions.ts` add parsing
 *  so a picker add and a line-command add produce identical rules. */
function parseAddLine(
  line: string,
): { toolName: string; ruleContent?: string; behavior: PermissionBehavior; layer: Layer } | { error: string } {
  const parts = line.trim().split(/\s+/).filter(Boolean);
  const spec = parts[0];
  if (!spec) return { error: "spec is required: toolName[:ruleContent]" };
  const colonAt = spec.indexOf(":");
  const toolName = colonAt < 0 ? spec : spec.slice(0, colonAt);
  const ruleContent = colonAt < 0 ? undefined : spec.slice(colonAt + 1);
  if (!toolName) return { error: "toolName cannot be empty" };
  const behaviorRaw = (parts[1] ?? "allow").toLowerCase();
  if (behaviorRaw !== "allow" && behaviorRaw !== "deny" && behaviorRaw !== "ask") {
    return { error: `behavior must be allow | ask | deny (got "${parts[1] ?? ""}")` };
  }
  const layerRaw = parts[2] ?? "local";
  if (!isLayer(layerRaw)) return { error: `layer must be one of: ${DESTINATIONS.join(", ")} (got "${parts[2] ?? ""}")` };
  if (layerRaw === "session" || layerRaw === "policy") {
    return { error: `layer "${layerRaw}" is managed elsewhere; pick ${DESTINATIONS.join(", ")}` };
  }
  return { toolName, ruleContent, behavior: behaviorRaw, layer: layerRaw };
}

export const PermissionsPicker: FC = () => {
  const [rules, setRules] = useState<FlatRule[]>(() => snapshot());
  const [tab, setTab] = useState<Tab>("allow");
  const [sub, setSub] = useState<Sub>("list");
  const [cursor, setCursor] = useState(0);
  const [detailsRule, setDetailsRule] = useState<FlatRule | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const mode = getModeSnapshot();

  const filtered = rules.filter((r) => r.behavior === tab);

  // Cursor stays in [0, filtered.length). When the active tab empties, the
  // cursor still points at slot 0; the render hides it.
  const safeCursor = Math.min(cursor, Math.max(0, filtered.length - 1));

  const refresh = (): void => {
    const upd = snapshot();
    setRules(upd);
    setCursor((c) => Math.min(c, Math.max(0, upd.filter((r) => r.behavior === tab).length - 1)));
  };

  // ── list keymap ──
  useInput(
    (ch, key) => {
      if (sub !== "list") return;
      if (key.escape) { closePicker(); return; }
      if (ch === "1") { setTab("allow"); setCursor(0); return; }
      if (ch === "2") { setTab("ask"); setCursor(0); return; }
      if (ch === "3") { setTab("deny"); setCursor(0); return; }
      if (ch === "[") {
        const i = TABS.findIndex((t) => t.key === tab);
        setTab(TABS[(i - 1 + TABS.length) % TABS.length].key);
        setCursor(0);
        return;
      }
      if (ch === "]") {
        const i = TABS.findIndex((t) => t.key === tab);
        setTab(TABS[(i + 1) % TABS.length].key);
        setCursor(0);
        return;
      }
      if (key.upArrow) { setCursor((c) => Math.max(0, c - 1)); return; }
      if (key.downArrow) {
        if (!filtered.length) return;
        setCursor((c) => Math.min(filtered.length - 1, c + 1));
        return;
      }
      if (ch === "a" || ch === "A") { setSub("add"); setAddError(null); return; }
      if (ch === "d" || ch === "D") {
        const r = filtered[safeCursor];
        if (r) { setDetailsRule(r); setSub("details"); }
        return;
      }
    },
    { isActive: sub === "list" },
  );

  // ── add sub-state ──
  if (sub === "add") {
    return (
      <Box flexDirection="column" borderStyle="round" borderColor={colors.brand} paddingX={1} marginY={spacing.sectionGap}>
        <Text bold>Add permission rule</Text>
        <Text dimColor>spec: toolName[:ruleContent] [allow|ask|deny] [local|project|user] (defaults: allow / local)</Text>
        {addError ? <Text color={colors.err}>{addError}</Text> : null}
        <Box marginTop={1}>
          <SelectList
            options={["cancel"]}
            allowCustom
            onSelect={(v) => {
              if (v.selected === 0) { setSub("list"); return; }
              const line = (v.custom ?? "").trim();
              if (!line) { setAddError("spec is required"); return; }
              const parsed = parseAddLine(line);
              if ("error" in parsed) { setAddError(parsed.error); return; }
              const u: PermissionUpdate = {
                type: "addRules",
                destination: parsed.layer === "user" ? "userSettings" : parsed.layer === "project" ? "projectSettings" : "localSettings",
                rules: [{ toolName: parsed.toolName, ...(parsed.ruleContent ? { ruleContent: parsed.ruleContent } : {}) }],
                behavior: parsed.behavior,
              };
              applyPermissionUpdates([u]);
              setFlash(`added ${parsed.behavior} → ${parsed.layer}: ${ruleLabel(parsed)}`);
              setSub("list");
              refresh();
            }}
          />
        </Box>
      </Box>
    );
  }

  // ── details sub-state (CC RuleDetails delete-confirm) ──
  if (sub === "details" && detailsRule) {
    const r = detailsRule;
    return (
      <Box flexDirection="column" borderStyle="round" borderColor={colors.warn} paddingX={1} marginY={spacing.sectionGap}>
        <Text bold color={colors.warn}>Delete {r.behavior} tool?</Text>
        <Text>{ruleLabel(r)}</Text>
        <Text dimColor>from layer: {r.layer}</Text>
        <Text dimColor>This rule will be removed from ~/.lucky/permissions.json. Esc to keep.</Text>
        <Box marginTop={1}>
          <SelectList
            options={["No", "Yes"]}
            allowCustom={false}
            onSelect={(v) => {
              if (v.selected === 1) {
                applyPermissionUpdates([{
                  type: "removeRules",
                  destination:
                    r.layer === "user" ? "userSettings" :
                    r.layer === "project" ? "projectSettings" :
                    r.layer === "session" ? "session" : "localSettings",
                  rules: [{ toolName: r.toolName, ...(r.ruleContent ? { ruleContent: r.ruleContent } : {}) }],
                }]);
                setFlash(`removed [${r.layer}:${r.index}] ${ruleLabel(r)}`);
                refresh();
              }
              setDetailsRule(null);
              setSub("list");
            }}
          />
        </Box>
      </Box>
    );
  }

  // ── list sub-state (default) ──
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={colors.brand} paddingX={1} marginY={spacing.sectionGap}>
      <Box justifyContent="space-between">
        <Text bold>Permission rules</Text>
        <Text dimColor>mode: </Text>
        <Text color={mode === "bypass-permissions" ? colors.warn : colors.brand} bold>{mode}</Text>
      </Box>

      {/* Tab strip — 1/2/3 hotkeys, [/] cycle. Empty active-tab still shows. */}
      <Box marginTop={1}>
        {TABS.map((t, i) => {
          const active = t.key === tab;
          const count = rules.filter((r) => r.behavior === t.key).length;
          return (
            <Box key={t.key} marginRight={spacing.sectionGap}>
              <Text dimColor>[{t.keyChar}]</Text>
              <Text color={active ? colors.brand : colors.info} bold={active}>
                {" "}{t.label} ({count})
              </Text>
            </Box>
          );
        })}
      </Box>

      {filtered.length === 0 ? (
        <Box marginTop={1}>
          <Text dimColor>No {tab} rules. {tab === "ask" ? "Ask rules force a prompt on every matching call." : tab === "deny" ? "Deny rules block matching calls outright." : "Allow rules auto-pass matching calls."}</Text>
        </Box>
      ) : (
        filtered.map((r, i) => {
          const active = i === safeCursor;
          const glyph = r.behavior === "deny" ? "✗" : r.behavior === "ask" ? "?" : "✓";
          const glyphColor = r.behavior === "deny" ? colors.err : r.behavior === "ask" ? colors.warn : colors.ok;
          return (
            <Box key={`${r.layer}:${r.index}`} marginLeft={2}>
              <Text color={active ? colors.brand : undefined} bold={active}>
                {active ? `${glyphs.select} ` : "  "}
              </Text>
              <Text color={glyphColor}>{glyph}</Text>
              <Text color={active ? colors.brand : undefined} bold={active}>
                {" "}{ruleLabel(r)}
              </Text>
              <Text dimColor> [{r.layer}]</Text>
            </Box>
          );
        })
      )}

      <Box marginTop={spacing.sectionGap}>
        {flash ? (
          <Text color={colors.ok}>{flash}</Text>
        ) : (
          <Text dimColor>1/2/3 or [/] tab · ↑/↓ move · a add · d delete · Esc close</Text>
        )}
      </Box>
    </Box>
  );
};
