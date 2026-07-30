import type { BuiltinCommandModule, LocalResult } from "./registry.js";
import type { PermissionLayers } from "@/utils/permissions/index.js";

const LAYERS = ["session", "project", "local", "user", "policy"] as const;
type Layer = (typeof LAYERS)[number];
const isLayer = (s: string | undefined): s is Layer => !!s && (LAYERS as readonly string[]).includes(s);

const label = (r: { toolName: string; ruleContent?: string }): string => `${r.toolName}${r.ruleContent ? `:${r.ruleContent}` : ""}`;

/** `/permissions` — Claude Code parity (alias concept: allowed-tools).
 *  Bare → interactive picker (browse + keyboard delete). Subcommands:
 *    list                                       show every rule grouped by layer
 *    add <toolName>[:ruleContent] [allow|deny] [layer]   append (default allow/local)
 *    remove <layer> <index>                     delete by layer + 0-based index
 *    mode [mode]                                show / set the permission mode
 *  Rules live in ~/.lucky/permissions.json (NOT config.json). add takes a CC
 *  ruleValue: a bare toolName is whole-tool; `bash:git diff` scopes to that
 *  command prefix. Mirrors the /api/v1/permissions route's write path. */
export const call = async (args: string): Promise<LocalResult> => {
  const parts = args.trim().split(/\s+/).filter(Boolean);
  const sub = parts[0];

  if (!sub) {
    const { openPicker } = await import("../stores/picker-store.js");
    openPicker("permissions");
    return { type: "skip" };
  }

  const { loadPermissions, writePermissions } = await import("@/utils/permissions/index.js");

  if (sub === "list") return { type: "text", value: renderRules(loadPermissions()) };

  if (sub === "add") {
    const spec = parts[1];
    if (!spec) {
      return { type: "text", value: "Usage: /permissions add <toolName>[:ruleContent] [allow|deny] [session|project|local|user|policy]" };
    }
    const [toolName, ruleContent] = spec.includes(":") ? spec.split(/:(.*)/s).slice(0, 2) : [spec];
    const behavior = parts[2] === "deny" ? "deny" : "allow";
    const layer: Layer = isLayer(parts[3]) ? parts[3] : "local";
    const next = { ...loadPermissions() };
    const rules = (next[layer] = [...next[layer]]);
    rules.push({ toolName, ...(ruleContent ? { ruleContent } : {}), behavior, createdAt: Date.now() });
    writePermissions(next);
    return { type: "text", value: `Added ${behavior} → ${layer}: ${toolName}${ruleContent ? `:${ruleContent}` : ""}` };
  }

  if (sub === "remove" || sub === "delete") {
    const layer = parts[1];
    const index = Number(parts[2]);
    if (!isLayer(layer)) return { type: "text", value: `Unknown layer. One of: ${LAYERS.join(", ")}` };
    const next = { ...loadPermissions() };
    const rules = next[layer];
    if (!Number.isInteger(index) || index < 0 || index >= rules.length) {
      return { type: "text", value: `Bad index. ${layer} has ${rules.length} rule(s) (0..${Math.max(0, rules.length - 1)}).` };
    }
    const removed = rules[index];
    next[layer] = rules.filter((_, i) => i !== index);
    writePermissions(next);
    return { type: "text", value: `Removed [${layer}:${index}] ${label(removed)}` };
  }

  if (sub === "mode") {
    const { getModeSnapshot, setMode } = await import("@/agents/core/mode-store.js");
    const next = parts[1];
    if (!next) return { type: "text", value: `Current permission mode: ${getModeSnapshot()}` };
    if (!["default", "plan", "accept-edits", "bypass-permissions"].includes(next)) {
      return { type: "text", value: `Unknown mode: ${next}. One of: default | plan | accept-edits | bypass-permissions` };
    }
    setMode(next as "default" | "plan" | "accept-edits" | "bypass-permissions");
    return { type: "text", value: `Permission mode: ${next}` };
  }

  return {
    type: "text",
    value: "Usage: /permissions [list | add <toolName>[:ruleContent] [allow|deny] [layer] | remove <layer> <index> | mode [mode]]",
  };
};

function renderRules(perm: PermissionLayers): string {
  const lines: string[] = [];
  for (const layer of LAYERS) {
    const rules = perm[layer];
    lines.push(`${layer} (${rules.length})`);
    if (!rules.length) { lines.push("  (none)"); continue; }
    rules.forEach((r, i) => lines.push(`  [${i}] ${r.behavior === "deny" ? "DENY " : "allow "} ${label(r)}`));
  }
  return lines.join("\n");
}
