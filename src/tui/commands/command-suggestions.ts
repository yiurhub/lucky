import Fuse from "fuse.js";
import type { CommandDef } from "./registry.js";
import { getSkillUsageScore } from "@/services/skill-usage.js";

/** Word separators treated as token boundaries when splitting a command
 *  name into fuzzy-searchable parts (mirrors CC's SEPARATORS). */
const SEPARATORS = /[:_-]/g;

type CommandSearchItem = {
  commandName: string;
  partKey: string[] | undefined;
  descriptionKey: string[];
  def: CommandDef;
};

// Fuse index keyed by the defs array identity — rebuilt only when the source
// list changes (defs is stable per session), not on every keystroke.
let fuseCache: { defs: CommandDef[]; fuse: Fuse<CommandSearchItem> } | null = null;

function buildSearchItems(defs: CommandDef[]): CommandSearchItem[] {
  return defs.map((def) => {
    const commandName = def.name;
    const parts = commandName.split(SEPARATORS).filter(Boolean);
    return {
      commandName,
      partKey: parts.length > 1 ? parts : undefined,
      descriptionKey: (def.description ?? "")
        .split(" ")
        .map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, ""))
        .filter(Boolean),
      def,
    };
  });
}

function getCommandFuse(defs: CommandDef[]): Fuse<CommandSearchItem> {
  if (fuseCache?.defs === defs) return fuseCache.fuse;
  const fuse = new Fuse(buildSearchItems(defs), {
    includeScore: true,
    threshold: 0.3,
    location: 0,
    distance: 100,
    keys: [
      { name: "commandName", weight: 3 },
      { name: "partKey", weight: 2 },
      { name: "descriptionKey", weight: 0.5 },
    ],
  });
  fuseCache = { defs, fuse };
  return fuse;
}

/** Empty query: CC (commandSuggestions.ts:312-379) leads with a recently-used
 *  bucket — the top-5 prompt-type commands by usage score — then the source
 *  buckets (builtin/plugin/skill) each alphabetical, minus the recent dups so
 *  nothing appears twice. Only `prompt` commands carry usage tracking (builtins
 *  are always present, so ranking them by frequency is noise). */
function rankEmpty(defs: CommandDef[]): CommandDef[] {
  const recentlyUsed = defs
    .filter((d) => d.type === "prompt")
    .map((d) => ({ d, score: getSkillUsageScore(d.name) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((item) => item.d);
  const recentNames = new Set(recentlyUsed.map((d) => d.name));

  const buckets: Record<string, CommandDef[]> = {};
  for (const d of defs) {
    if (recentNames.has(d.name)) continue;
    (buckets[d.source ?? "builtin"] ??= []).push(d);
  }
  const order = ["builtin", "plugin", "skill"];
  const out: CommandDef[] = [...recentlyUsed];
  const seen = new Set<string>();
  const flush = (key: string) => {
    buckets[key].sort((a, b) => a.name.localeCompare(b.name));
    out.push(...buckets[key]);
    seen.add(key);
  };
  for (const key of order) if (buckets[key]) flush(key);
  for (const key of Object.keys(buckets)) if (!seen.has(key)) flush(key);
  return out;
}

/**
 * Rank command defs for a `/query` input. Mirrors Claude Code's
 * commandSuggestions: Fuse fuzzy match (commandName > name parts >
 * description) re-sorted to prioritise exact/prefix name hits over weak
 * description fuzz. Empty query returns every def in source-priority order.
 * Returns `[]` when the input isn't a bare slash command (no leading `/`,
 * or already has arguments).
 */
export function rankCommandDefs(input: string, defs: CommandDef[]): CommandDef[] {
  if (!input.startsWith("/")) return [];
  if (input.includes(" ")) return [];
  const query = input.slice(1).toLowerCase().trim();
  if (query === "") return rankEmpty(defs);

  const results = getCommandFuse(defs).search(query);
  const withMeta = results.map((r) => ({
    r,
    name: r.item.commandName.toLowerCase(),
    // CC (commandSuggestions.ts:417-420): only prompt-type commands carry a
    // usage score; builtins get 0 so they never win the usage tiebreaker.
    usage: r.item.def.type === "prompt" ? getSkillUsageScore(r.item.commandName) : 0,
  }));
  withMeta.sort((a, b) => {
    const aExact = a.name === query;
    const bExact = b.name === query;
    if (aExact && !bExact) return -1;
    if (bExact && !aExact) return 1;
    const aPrefix = a.name.startsWith(query);
    const bPrefix = b.name.startsWith(query);
    if (aPrefix && !bPrefix) return -1;
    if (bPrefix && !aPrefix) return 1;
    if (aPrefix && bPrefix && a.name.length !== b.name.length) return a.name.length - b.name.length;
    // CC (commandSuggestions.ts:466-472): Fuse score decides when it differs
    // by more than 0.1; within that band, the more frequently-used skill wins.
    const scoreDiff = (a.r.score ?? 0) - (b.r.score ?? 0);
    if (Math.abs(scoreDiff) > 0.1) return scoreDiff;
    return b.usage - a.usage;
  });
  return withMeta.map((m) => m.r.item.def);
}
