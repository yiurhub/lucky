/** `lucky init` — interactive guided setup wizard + boot.
 *
 *  Hermes `hermes setup` parity in STRUCTURE + mechanics: every section is a
 *  real, functional configurator that writes live config / calls the real
 *  service (never a stub). Hermes's setup owns Model, TTS, Tools, Terminal,
 *  Gateway, Agent Settings; lucky is a different app, so the wizard covers the
 *  surfaces lucky actually has — Model & Provider, Persona, TTS, Memory,
 *  Knowledge, Skills, MCP — each doing real work, hermes-styled. */
import { Command } from "commander";
import React, { useState } from "react";
import { Box, Text, useInput, useApp, render as inkRender } from "ink";
import { installProcessLog } from "@/utils/logger.js";
import { initOnce } from "@/services/bootstrap/init.js";
import { setup } from "@/services/bootstrap/setup.js";
import { awaitAllPhases } from "@/services/bootstrap/state.js";
import { loadConfig, writeConfig, getLuckyDir } from "@/config/index.js";
import type { Provider } from "@/config/schemas.js";
import { fetchProviderModels } from "@/services/providers/providers.js";
import { PROVIDER_PRESETS, CURATED_MODELS } from "@/services/providers/presets.js";
import { getPersona, writePersona, DEFAULT_PERSONA } from "@/services/persona/persona.js";
import { addKnowledge, getKnowledgeStats } from "@/services/memory/knowledge.js";
import { list as listSkills, install as installSkill, installSource } from "@/services/skills/skill.js";
import { search as unifiedSearch, BUILTIN_MCP_ENTRIES, installMcpCatalogEntry } from "@/services/plugins/registry.js";
import { join } from "path";

/** Hermes `_query_matches` (curses_ui.py:14) — every whitespace-separated
 *  token of the query must be a case-insensitive subsequence of the label.
 *  Empty query matches all. */
function queryMatches(label: string, query: string): boolean {
  const norm = label.toLowerCase();
  for (const tok of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    let pos = 0;
    for (const ch of tok) {
      pos = norm.indexOf(ch, pos);
      if (pos < 0) return false;
      pos += 1;
    }
  }
  return true;
}

/** Hermes `curses_radiolist` (curses_ui.py:622) parity: ●/○ single-select.
 *  Keys (read_menu_key, curses_ui.py:295): ↑/k up, ↓/j down, ENTER/SPACE
 *  select, q or ESC cancel. When `searchable`, `/` opens a type-to-filter
 *  prompt (subsequence AND); in search mode arrows still navigate, BACKSPACE
 *  edits, Ctrl+U clears, ESC stops + clears the query, ENTER confirms. Cursor
 *  wraps within the filtered list. */
function RadioList({ title, options, defaultIndex, searchable, onDone }: {
  title: string;
  options: Array<{ label: string; status?: "ok" | "fail" }>;
  defaultIndex: number;
  searchable?: boolean;
  onDone: (r: { selected: number; cancelled: boolean }) => void;
}): React.ReactElement {
  const { exit } = useApp();
  const [idx, setIdx] = useState(defaultIndex);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);

  const filteredIdxs = searchable && query
    ? options.map((_, i) => i).filter((i) => queryMatches(options[i].label, query))
    : options.map((_, i) => i);

  const move = (delta: number) => {
    if (filteredIdxs.length === 0) return;
    setIdx((cur) => {
      const pos = filteredIdxs.indexOf(cur);
      const base = pos >= 0 ? pos : 0;
      return filteredIdxs[(base + delta + filteredIdxs.length) % filteredIdxs.length];
    });
  };

  useInput((char, key) => {
    if (searching) {
      if (key.escape) { setSearching(false); setQuery(""); return; }
      if (key.return) { if (filteredIdxs.length === 0) return; exit(); onDone({ selected: idx, cancelled: false }); return; }
      if (key.upArrow) { move(-1); return; }
      if (key.downArrow) { move(1); return; }
      if (key.backspace || key.delete) { setQuery((q) => q.slice(0, -1)); return; }
      if (key.ctrl && char === "u") { setQuery(""); return; }
      if (char && !key.ctrl && !key.meta && char.length === 1 && char.charCodeAt(0) >= 32) setQuery((q) => q + char);
      return;
    }
    if (searchable && char === "/") { setSearching(true); return; }
    if (key.upArrow || char === "k") { move(-1); return; }
    if (key.downArrow || char === "j") { move(1); return; }
    if (key.return || char === " ") { exit(); onDone({ selected: idx, cancelled: false }); return; }
    if (key.escape || char === "q") { exit(); onDone({ selected: defaultIndex, cancelled: true }); }
  });

  const hint = searching
    ? `  Search: ${query}▎  BACKSPACE edit  Ctrl+U clear  ESC stop`
    : searchable
      ? "  ↑↓ navigate  ENTER/SPACE select  / search  ESC cancel"
      : "  ↑↓ navigate  ENTER/SPACE select  ESC cancel";

  return (
    <Box flexDirection="column">
      <Text bold color="yellow">{title}</Text>
      <Text> </Text>
      <Text dimColor>{hint}</Text>
      <Text> </Text>
      {filteredIdxs.length === 0 ? (
        <Text dimColor>{"  No matches"}</Text>
      ) : filteredIdxs.map((i) => {
        const opt = options[i];
        const cur = i === idx;
        return (
          <Box key={i}>
            <Text color={cur ? "green" : undefined} bold={cur}>{cur ? "→" : " "} ({cur ? "●" : "○"}) </Text>
            <Text color={cur ? "green" : undefined} bold={cur}>{opt.label}{opt.status === "ok" ? " ✓" : opt.status === "fail" ? " ✗" : ""}</Text>
          </Box>
        );
      })}
    </Box>
  );
}

/** Hermes `cli_output.prompt` / `secret_prompt.masked_secret_prompt` parity —
 *  a plain inline `question [default]: ` line (yellow). No cursor glyph or
 *  arrow chrome; typed chars appear after the colon, masked as `*` (hermes
 *  uses `*`) when `masked`. A prefilled secret default shows `********` so the
 *  value is never echoed. Enter submits (empty → def), Esc = def. */
function TextInput({ question, def, masked, onDone }: {
  question: string; def?: string; masked?: boolean; onDone: (v: string) => void;
}): React.ReactElement {
  const { exit } = useApp();
  const [val, setVal] = useState("");
  useInput((char, key) => {
    if (key.return) { exit(); onDone(val.trim() || def || ""); }
    else if (key.escape) { exit(); onDone(def ?? ""); }
    else if (key.backspace || key.delete) setVal((v) => v.slice(0, -1));
    else if (char && !key.ctrl && !key.meta) setVal((v) => v + char);
  });
  const defDisplay = masked && def ? "********" : def;
  const shown = masked ? "*".repeat(val.length) : val;
  return (
    <Box>
      <Text bold color="yellow">{`  ${question}${defDisplay ? ` [${defDisplay}]` : ""}: ${shown}`}</Text>
    </Box>
  );
}

async function promptRadio(title: string, options: Array<{ label: string; status?: "ok" | "fail" }>, def: number, searchable?: boolean) {
  return new Promise<{ selected: number; cancelled: boolean }>((resolve) => {
    const { unmount } = inkRender(<RadioList title={title} options={options} defaultIndex={def} searchable={searchable} onDone={(r) => { unmount(); resolve(r); }} />);
  });
}
async function promptText(question: string, def?: string) {
  return new Promise<string>((resolve) => {
    const { unmount } = inkRender(<TextInput question={question} def={def} onDone={(v) => { unmount(); resolve(v); }} />);
  });
}
async function promptTextMasked(question: string, def?: string) {
  return new Promise<string>((resolve) => {
    const { unmount } = inkRender(<TextInput question={question} def={def} masked onDone={(v) => { unmount(); resolve(v); }} />);
  });
}

/** Hermes `prompt_yes_no` (setup.py:299) parity — `{question} (Y/n): ` text
 *  prompt; Enter = default, a `y`-leading answer is true, else false. */
async function promptYesNo(question: string, def: boolean): Promise<boolean> {
  const hint = def ? "Y/n" : "y/N";
  const raw = await promptText(`${question} (${hint})`);
  if (!raw) return def;
  return raw.toLowerCase().startsWith("y");
}

// ── Hermes cli_output.py print helpers (verbatim colour/prefix) ───────
const C = { reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m", green: "\x1b[32m", yellow: "\x1b[33m", magenta: "\x1b[35m", cyan: "\x1b[36m" };
const ok = (s: string) => `${C.green}✓ ${s}${C.reset}`;
const warn = (s: string) => `${C.yellow}⚠ ${s}${C.reset}`;
const info = (s: string) => `${C.dim}  ${s}${C.reset}`;
/** Hermes `print_header` (setup.py:155) — `◆ title` bold cyan. */
const header = (s: string) => console.log(`\n${C.cyan}${C.bold}◆ ${s}${C.reset}`);

/** Hermes setup.py box parity: a ruled box with a centred title in the given
 *  colour — the wizard banner and the green completion card. */
function drawBox(title: string, color: string, width = 59): void {
  const inner = width - 2;
  const mid = `${color}${C.bold}│${title.padStart(Math.floor((inner + title.length) / 2)).padEnd(inner)}│${C.reset}`;
  console.log(`\n${color}${C.bold}┌${"─".repeat(inner)}┐${C.reset}`);
  console.log(mid);
  console.log(`${color}${C.bold}└${"─".repeat(inner)}┘${C.reset}`);
}

/** Hermes `_skip_configured_section` (setup.py:2329) parity — returns whether
 *  the wizard should RUN the section. NOT configured → always run (the wizard's
 *  job is to configure it); configured → print `✓ {label}: {detail}` then ask
 *  `Reconfigure? (y/N)` (default No = skip). Hermes shows no failure marker for
 *  an unconfigured section, and neither do we. */
async function shouldRun(label: string, configured: boolean, detail?: string): Promise<boolean> {
  if (!configured) return true;
  console.log(ok(`${label}${detail ? `: ${detail}` : ""}`));
  return promptYesNo(`Reconfigure ${label.toLowerCase()}?`, false);
}

// ── Sections ──────────────────────────────────────────────────────────

/** Hermes `_model_flow_api_key_provider` (`model_setup_flows.py:2533`) port —
 *  pick provider → endpoint → masked key → connect+list → pick model → persist.
 *  Writes the provider record + default model inline to config.json (NOT
 *  providers.json / .env) so it flows through getEffectiveProviders() to chat. */
async function sectionModel(config: any) {
  header("Model & Provider");
  const cur = config.defaults?.model?.primary ?? "";
  if (!await shouldRun("Model & provider", !!cur, cur)) return;

  const presets = PROVIDER_PRESETS;
  const curProv = cur.split("/")[0];

  // 1. Pick provider — status ✓ when already seeded into config.json.
  const picker: Array<{ label: string; status?: "ok" | "fail" }> = [
    ...presets.map((p) => ({ label: p.name, status: config.models?.providers?.[p.id] ? ("ok" as const) : undefined })),
    { label: "Custom endpoint" },
    { label: "Skip" },
  ];
  const pr = await promptRadio("Select provider", picker, Math.max(0, presets.findIndex((p) => p.id === curProv)), true);
  if (pr.cancelled || pr.selected === picker.length - 1) { console.log(info("Skipped model setup.")); return; }

  // 2. Resolve endpoint + protocol.
  let name: string, baseUrl: string, api: Provider["api"], authRequired: boolean, presetId: string | undefined;
  if (pr.selected === presets.length) {
    name = await promptText("Provider name (config key)", curProv || "custom");
    baseUrl = await promptText("Base URL", "https://");
    const protocols: Provider["api"][] = ["openai", "anthropic-messages", "ollama"];
    const ar = await promptRadio("API protocol", protocols.map((p) => ({ label: p === "openai" ? "openai (OpenAI-compatible)" : p })), 0);
    if (ar.cancelled) { console.log(info("Cancelled.")); return; }
    api = protocols[ar.selected];
    authRequired = true;  // blank key accepted for no-auth local endpoints
    presetId = undefined;
  } else {
    const preset = presets[pr.selected];
    presetId = preset.id;
    name = preset.id;
    if (preset.docUrl) console.log(info(`Get a key: ${preset.docUrl}`));
    baseUrl = await promptText("Base URL", preset.baseUrl);
    api = preset.api;
    authRequired = preset.authRequired;
  }

  // 3. API key — masked; prefilled from existing config.json key or the preset's
  //    env var (hermes resolves an existing key before prompting).
  let apiKey = "";
  if (authRequired) {
    const inConfig = config.models?.providers?.[name]?.apiKey as string | undefined;
    const envName = presetId ? presets.find((p) => p.id === presetId)?.keyEnvVar : undefined;
    const envVal = envName ? process.env[envName] : undefined;
    const prefill = inConfig || envVal;
    if (prefill) console.log(ok(prefill === inConfig ? "Current key detected — Enter to keep" : `${envName} found in env — Enter to use`));
    apiKey = await promptTextMasked("API key (blank = no key)", prefill);
  }

  // 4. Connect + list (hermes probe_api_models parity). Retry / manual fallback.
  let models: string[] | null = null;
  while (models === null) {
    console.log(info(`Testing connection to ${baseUrl} …`));
    const res = await fetchProviderModels(baseUrl, apiKey, api);
    if (res.ok) {
      console.log(ok(`Connected — ${res.models.length} model(s) available`));
      // Adopt the working base only for OpenAI-compatible servers — ChatOpenAI
      // needs the /v1 segment in the base (a custom endpoint entered without it
      // gets fixed here). ChatAnthropic appends /v1 itself, so never adopt there
      // (it would double to /v1/v1/messages). Matches the protocol split in
      // factory/llm.ts.
      if (api.startsWith("openai") || api === "ollama") baseUrl = res.resolvedBaseUrl;
      models = res.models;
      break;
    }
    console.log(warn(`Connection failed: ${res.error}`));
    const next = await promptRadio("What next?", [
      { label: "Use curated list / enter manually" },
      { label: "Retry connection" },
      { label: "Cancel" },
    ], 0);
    if (next.cancelled || next.selected === 2) { console.log(info("Cancelled.")); return; }
    if (next.selected === 0) { models = []; break; }
    // selected === 1 → loop retries
  }

  // Curated fallback when the live list came back empty.
  if (models.length === 0 && presetId) {
    const curated = CURATED_MODELS[presetId] ?? [];
    if (curated.length) { console.log(info(`Using curated ${presetId} model list.`)); models = [...curated]; }
  }

  // 5. Pick default model.
  const curModel = cur.split("/")[1];
  const opts: Array<{ label: string; status?: "ok" | "fail" }> = [
    ...models.map((id) => ({ label: id })),
    { label: "Enter custom model id" },
    { label: "Skip (set later)" },
  ];
  const mr = await promptRadio("Select default model", opts, Math.max(0, models.indexOf(curModel)), true);
  if (mr.cancelled || mr.selected === opts.length - 1) { console.log(info("Skipped model selection.")); return; }
  let modelId: string;
  if (mr.selected === opts.length - 2) {
    modelId = await promptText("Model id", curModel || "");
    if (!modelId) { console.log(info("Cancelled.")); return; }
  } else {
    modelId = models[mr.selected];
  }

  // 6. Persist to config.json — provider record + default selection. Minimal
  //    (one model entry); getEffectiveModelConfig resolves "name/modelId".
  if (!config.models) config.models = { providers: {} };
  if (!config.models.providers) config.models.providers = {};
  const displayName = presetId ? presets.find((p) => p.id === presetId)?.name : undefined;
  config.models.providers[name] = {
    baseUrl,
    apiKey,
    api,
    ...(displayName ? { displayName } : {}),
    models: [{ id: modelId, name: modelId, input: ["text"] }],
  };
  if (!config.defaults) config.defaults = { model: { primary: "" }, tts: { primary: "" } };
  if (!config.defaults.model) config.defaults.model = { primary: "" };
  config.defaults.model.primary = `${name}/${modelId}`;
  writeConfig(config);
  console.log(ok(`Default model: ${name}/${modelId}`));
  console.log(info(`Saved to ~/.lucky/config.json under models.providers.${name}`));
}

/** Lucky-specific identity editor (hermes has no persona section). Edits the
 *  active persona's name + one-line character and persists it through the
 *  persona service so the change survives restarts. */
async function sectionPersona() {
  header("Persona");
  const cur = (await getPersona("lucky")) ?? DEFAULT_PERSONA;
  const detail = cur.character ? `${cur.name} · character set` : cur.name;
  if (!await shouldRun("Persona", true, detail)) return;
  const name = await promptText("Character name", cur.name);
  const character = await promptText("Character / tagline (one line)", cur.character ?? "");
  await writePersona({ ...cur, name: name || cur.name, character });
  console.log(ok(`Persona: ${name || cur.name}`));
  console.log(info(`Saved to ~/.lucky/characters/${cur.id}/persona.json`));
}

async function sectionTTS(config: any) {
  header("Text-to-Speech");
  const cur = config.tts?.provider ?? "edge";
  if (!await shouldRun("TTS", true, cur)) return;
  const provs = [
    { id: "edge", label: "Edge TTS (free, no setup)" },
    { id: "openai", label: "OpenAI TTS (needs API key)" },
    { id: "minimax", label: "MiniMax TTS (needs API key)" },
  ];
  const r = await promptRadio("Select TTS provider", [
    ...provs.map((p) => ({ label: p.label, status: p.id === cur ? ("ok" as const) : undefined })),
    { label: "Keep current" },
  ], Math.max(0, provs.findIndex((p) => p.id === cur)));
  if (!r.cancelled && r.selected < provs.length && provs[r.selected].id !== cur) {
    if (!config.tts) config.tts = {};
    config.tts.provider = provs[r.selected].id;
    writeConfig(config);
    console.log(ok(`TTS: ${provs[r.selected].id}`));
  }
}

/** Hermes "memory" toolset toggle parity — lucky's memory is a mem0-backed
 *  local store, so the choice is on (provider "mem0") vs off (""). Writes
 *  config.memory inline. */
async function sectionMemory(config: any) {
  header("Memory");
  const cur = config.memory?.provider ?? "mem0";
  if (!await shouldRun("Memory", true, cur === "" ? "off" : cur)) return;
  const opts = [
    { id: "mem0", label: "Enabled — mem0 (local semantic memory)" },
    { id: "", label: "Disabled" },
  ];
  const r = await promptRadio("Memory subsystem", opts.map((o) => ({ label: o.label, status: o.id === cur ? ("ok" as const) : undefined })), Math.max(0, opts.findIndex((o) => o.id === cur)));
  if (r.cancelled) return;
  if (!config.memory) config.memory = { dataDir: join(getLuckyDir(), "workspaces", "memory"), provider: "", memoryCharLimit: 2200, userCharLimit: 1375 };
  config.memory.provider = opts[r.selected].id;
  writeConfig(config);
  console.log(ok(`Memory: ${opts[r.selected].id === "" ? "off" : opts[r.selected].id}`));
}

/** Lucky-specific (hermes has no knowledge section): add knowledge documents to
 *  the active character's KB through the knowledge service. Repeats until done. */
async function sectionKnowledge() {
  header("Knowledge");
  let stats: { characters: string[]; documents: number };
  try { stats = await getKnowledgeStats(); } catch { stats = { characters: [], documents: 0 }; }
  if (!await shouldRun("Knowledge", true, `${stats.documents} doc(s)`)) return;
  while (true) {
    const name = await promptText("Document name (e.g. backstory.md)", "");
    if (!name) { console.log(info("Skipped.")); break; }
    const content = await promptText("Content (one line)", "");
    if (!content) { console.log(info("Skipped.")); break; }
    try {
      await addKnowledge("lucky", name, content);
      console.log(ok(`Added: ${name}`));
      console.log(info(`Saved to ~/.lucky/knowledge/lucky/${name}`));
    } catch (e) { console.log(warn(`Failed: ${(e as Error).message}`)); }
    if (!await promptYesNo("Add another?", false)) break;
  }
}

/** Hermes `skills` toolset + `hermes skills` CLI parity: install skills from
 *  all enabled sources (unified search). Search → pick → install, or pull
 *  the default bundle — all through the real skill service. */
async function sectionSkills() {
  header("Skills");
  const count = (await listSkills()).length;
  if (!await shouldRun("Skills", count > 0, count > 0 ? `${count} installed` : undefined)) return;
  const r = await promptRadio("Skills", [
    { label: "Search all skill sources" },
    { label: "Install default bundle (anthropics/skills)" },
    { label: "Skip" },
  ], 0);
  if (r.cancelled || r.selected === 2) { console.log(info("Skipped.")); return; }
  if (r.selected === 1) {
    console.log(info("Installing anthropics/skills …"));
    const res = await installSource("anthropics/skills");
    const okCount = res.filter((x) => x.ok).length;
    console.log(okCount > 0 ? ok(`Installed ${okCount} skill(s)`) : warn("No skills installed"));
    return;
  }
  const q = await promptText("Search query", "");
  if (q.trim().length < 2) { console.log(info("Skipped.")); return; }
  let results;
  try { ({ results } = await unifiedSearch("skill", q)); } catch (e) { console.log(warn(`Search failed: ${(e as Error).message}`)); return; }
  if (results.length === 0) { console.log(warn("No results.")); return; }
  const trustLabel: Record<string, string> = { builtin: "★", trusted: "✓", community: "·" };
  const opts = [
    ...results.map((h) => ({ label: `${h.name} — ${h.source} [${trustLabel[h.trust] ?? h.trust}]` })),
    { label: "Back" },
  ];
  const pr = await promptRadio(`Results (${results.length})`, opts, 0, true);
  if (pr.cancelled || pr.selected === opts.length - 1) return;
  const hit = results[pr.selected];
  console.log(info(`Installing ${hit.id} (from ${hit.registryId}) …`));
  const res = await installSkill(hit.id, hit.registryId);
  if (res.ok) console.log(ok(`Installed: ${res.skill?.name ?? hit.id}`));
  else console.log(warn(`Install failed: ${res.error}`));
}

/** Hermes `hermes mcp add` + MCP catalog parity, surfaced in the wizard.
 *  Browse built-in catalog / search MCP registry / add manually — all
 *  through the real registry + catalog services. */
async function sectionMCP(config: any) {
  header("MCP Servers");
  const servers = Object.keys(config.mcpServers ?? {});
  if (!await shouldRun("MCP", servers.length > 0, servers.length > 0 ? servers.join(", ") : undefined)) return;
  const r = await promptRadio("MCP Servers", [
    { label: "Browse built-in catalog" },
    { label: "Search MCP registry" },
    { label: "Add manually (stdio/http)" },
    { label: "Skip" },
  ], 0);
  if (r.cancelled || r.selected === 3) { console.log(info("Skipped.")); return; }

  if (r.selected === 0) {
    // Browse built-in catalog
    const entries = [...BUILTIN_MCP_ENTRIES];
    if (entries.length === 0) { console.log(warn("No catalog entries found.")); return; }
    const opts = [
      ...entries.map((e) => ({ label: `${e.name} — ${e.description}` })),
      { label: "Back" },
    ];
    const pr = await promptRadio("MCP Catalog", opts, 0, true);
    if (pr.cancelled || pr.selected === opts.length - 1) return;
    const entry = entries[pr.selected];
    console.log(info(`Installing ${entry.name} …`));
    try {
      await installMcpCatalogEntry(entry.name);
      console.log(ok(`MCP server added: ${entry.name}`));
    } catch (e) {
      console.log(warn(`Install failed: ${(e as Error).message}`));
    }
    return;
  }

  if (r.selected === 1) {
    // Search MCP registry (official + catalog)
    const q = await promptText("Search query", "");
    if (q.trim().length < 2) { console.log(info("Skipped.")); return; }
    let results;
    try { ({ results } = await unifiedSearch("mcp", q)); } catch (e) { console.log(warn(`Search failed: ${(e as Error).message}`)); return; }
    if (results.length === 0) { console.log(warn("No results.")); return; }
    const opts = [
      ...results.map((h) => ({ label: `${h.name} — ${h.source}${h.transport ? ` [${h.transport}]` : ""}` })),
      { label: "Back" },
    ];
    const pr = await promptRadio(`Results (${results.length})`, opts, 0, true);
    if (pr.cancelled || pr.selected === opts.length - 1) return;
    const hit = results[pr.selected];
    // For catalog entries, use the catalog installer
    if (hit.registryId === "mcp-catalog") {
      try {
        await installMcpCatalogEntry(hit.id);
        console.log(ok(`MCP server added: ${hit.id}`));
      } catch (e) { console.log(warn(`Install failed: ${(e as Error).message}`)); }
    } else if (hit.spec) {
      // Official registry hit with resolved spec
      if (!config.mcpServers) config.mcpServers = {};
      config.mcpServers[hit.id] = hit.spec;
      writeConfig(config);
      console.log(ok(`MCP server added: ${hit.id}`));
      console.log(info("Connected on next boot."));
    } else {
      console.log(warn("No install spec available for this entry."));
    }
    return;
  }

  // Manual entry (r.selected === 2)
  const name = await promptText("Server name (config key)", "");
  if (!name) { console.log(info("Skipped.")); return; }
  const tr = await promptRadio("Transport", [
    { label: "stdio (local command)" },
    { label: "http (remote URL)" },
  ], 0);
  if (tr.cancelled) return;
  if (!config.mcpServers) config.mcpServers = {};
  if (tr.selected === 0) {
    const command = await promptText("Command", "npx");
    if (!command) { console.log(info("Skipped.")); return; }
    const argsRaw = await promptText("Args (space-separated)", "");
    const envRaw = await promptText("Env (KEY=VAL, comma-separated)", "");
    const args = argsRaw.trim() ? argsRaw.trim().split(/\s+/) : undefined;
    const env: Record<string, string> = {};
    if (envRaw.trim()) for (const pair of envRaw.split(",")) { const i = pair.indexOf("="); if (i > 0) env[pair.slice(0, i).trim()] = pair.slice(i + 1).trim(); }
    config.mcpServers[name] = { command, ...(args ? { args } : {}), ...(Object.keys(env).length ? { env } : {}) };
  } else {
    const url = await promptText("Server URL", "https://");
    if (!url || url === "https://") { console.log(info("Skipped.")); return; }
    config.mcpServers[name] = { url };
  }
  writeConfig(config);
  console.log(ok(`MCP server added: ${name}`));
  console.log(info("Connected on next boot."));
}

/** Hermes `_print_setup_summary` parity — report what the wizard configured,
 *  then point at the on-disk homes of the rest. */
function printSummary(config: any) {
  header("Setup Summary");
  const model = config.defaults?.model?.primary;
  console.log(model ? ok(`Model: ${model}`) : warn("Model: not set"));
  console.log(ok(`TTS: ${config.tts?.provider ?? "edge"}`));
  const mem = config.memory?.provider ?? "mem0";
  console.log(ok(`Memory: ${mem === "" ? "off" : mem}`));
  const servers = Object.keys(config.mcpServers ?? {});
  console.log(servers.length ? ok(`MCP: ${servers.join(", ")}`) : info("MCP: none"));
  console.log(info("On disk / via CLI:"));
  console.log(info("  Persona:    ~/.lucky/characters/lucky/persona.json"));
  console.log(info("  Knowledge:  ~/.lucky/knowledge/lucky/"));
  console.log(info("  Skills:     ~/.lucky/workspaces/skills/  (lucky skill search|install)"));
  drawBox("✓ Setup Complete!", C.green);
  console.log(info("Run `lucky` to start chatting."));
}

// ── Command ───────────────────────────────────────────────────────────
export function createInitCommand(): Command {
  return new Command("init")
    .description("Run guided setup wizard + boot. Safe to re-run.")
    .option("--no-wizard", "skip the interactive wizard, just init in place")
    .action(async (opts: { wizard?: boolean }) => {
      installProcessLog();
      await initOnce();
      if (opts.wizard !== false) {
        const config = loadConfig() as any;
        drawBox("Lucky Setup Wizard", C.magenta);
        console.log(info("↑↓ navigate  Enter confirm  Esc skip each section"));
        header("Configuration Location");
        console.log(info(`Config file:  ${join(getLuckyDir(), "config.json")}`));
        console.log(info(`Data folder:  ${getLuckyDir()}`));
        await sectionModel(config);
        await sectionPersona();
        await sectionTTS(config);
        await sectionMemory(config);
        await sectionKnowledge();
        await sectionSkills();
        await sectionMCP(config);
        printSummary(config);
      }
      await setup();
      await awaitAllPhases();
      process.exit(0);
    });
}
