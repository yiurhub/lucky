/** `lucky init` — interactive guided setup wizard + boot.
 *  Hermes `hermes setup` parity: keyboard-navigable (↑↓ Enter Esc),
 *  each section shows ✓/✗ and lets you reconfigure or skip. */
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
import { existsSync, readFileSync } from "fs";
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
const C = { reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m", red: "\x1b[31m", green: "\x1b[32m", yellow: "\x1b[33m", magenta: "\x1b[35m", cyan: "\x1b[36m" };
const ok = (s: string) => `${C.green}✓ ${s}${C.reset}`;
const fail = (s: string) => `${C.red}✗ ${s}${C.reset}`;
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

/** Hermes `_skip_configured_section` (setup.py:2329) parity. When the section
 *  is already configured: print `✓ {label}: {detail}` then `Reconfigure? (y/N)`
 *  (default No = skip). When NOT configured: print a dim neutral line and return
 *  false — hermes shows NO failure marker for an unconfigured wizard section (it
 *  silently runs setup; lucky's hint-sections auto-init on first boot, so we
 *  note that and skip). Never emits a red ✗ here. */
async function askReconfigure(label: string, configured: boolean, detail?: string): Promise<boolean> {
  if (!configured) { console.log(info(`${label}: not configured`)); return false; }
  console.log(ok(`${label}${detail ? `: ${detail}` : ""}`));
  return promptYesNo(`Reconfigure ${label.toLowerCase()}?`, false);
}

// ── Sections ──────────────────────────────────────────────────────────
const luckyDir = () => getLuckyDir();

/** Hermes `_model_flow_api_key_provider` (`model_setup_flows.py:2533`) port —
 *  pick provider → endpoint → masked key → connect+list → pick model → persist.
 *  Writes the provider record + default model inline to config.json (NOT
 *  providers.json / .env) so it flows through getEffectiveProviders() to chat. */
async function sectionModel(config: any) {
  header("Model & Provider");
  const cur = config.defaults?.model?.primary ?? "";
  if (!await askReconfigure("Model & provider", !!cur, cur)) return;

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

async function sectionPersona(_config: any) {
  header("Persona");
  const p = join(luckyDir(), "characters", "lucky", "persona.json");
  const ex = existsSync(p);
  let name = "lucky";
  if (ex) { try { name = JSON.parse(readFileSync(p, "utf-8")).name ?? "lucky"; } catch {} }
  if (await askReconfigure("Persona", ex, ex ? `"${name}"` : undefined)) {
    console.log(info(`Edit: ${p}`));
  }
}

async function sectionTTS(config: any) {
  header("Text-to-Speech");
  const cur = config.tts?.provider ?? "edge";
  const provs = [
    { id: "edge", label: "Edge TTS (free, no setup)" },
    { id: "openai", label: "OpenAI TTS (needs API key)" },
    { id: "minimax", label: "MiniMax TTS (needs API key)" },
  ];
  console.log(ok(`Current: ${cur}`));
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

async function sectionMemory(_config: any) {
  header("Memory");
  const ex = existsSync(join(luckyDir(), "workspaces", "memory"));
  if (await askReconfigure("Memory workspace", ex, ex ? "initialized" : undefined)) {
    console.log(info("Memory uses mem0 with Ollama embedder (default)."));
  }
}

async function sectionKnowledge(_config: any) {
  header("Knowledge Base");
  const f = join(luckyDir(), "knowledge", "lucky", "facts.json");
  let n = 0;
  if (existsSync(f)) { try { const a = JSON.parse(readFileSync(f, "utf-8")); n = Array.isArray(a) ? a.length : 0; } catch {} }
  if (await askReconfigure("Knowledge base", existsSync(f), n > 0 ? `${n} facts` : undefined)) {
    console.log(info(`Create ${f} with your facts.`));
  }
}

/** Functional skill setup — reuses the real skill service (skills.sh hub):
 *  show installed, then either seed the default catalog (`anthropics/skills`,
 *  the hermes "seed bundled catalog" analog) or search & install a specific
 *  skill. No stubs — every branch calls the service. */
async function sectionSkills(_config: any) {
  header("Skills");
  const { list, installSource, searchHub, install } = await import("@/services/skills/skill.js");
  const installed = await list();
  if (installed.length) {
    console.log(ok(`Skills: ${installed.length} installed`));
    for (const s of installed.slice(0, 8)) console.log(info(`${s.name}: ${s.description}`));
    if (installed.length > 8) console.log(info(`…and ${installed.length - 8} more`));
  } else {
    console.log(info("Skills: none installed yet"));
  }
  console.log(info("Hub: skills.sh · Default source: anthropics/skills"));

  const r = await promptRadio("Skills", [
    { label: "Search & install a skill" },
    { label: "Install default catalog (anthropics/skills)" },
    { label: "Skip" },
  ], 2);
  if (r.cancelled || r.selected === 2) return;

  if (r.selected === 1) {
    console.log(info("Installing default catalog …"));
    const results = await installSource("anthropics/skills");
    const good = results.filter((x) => x.ok).length;
    console.log(good ? ok(`Installed ${good} skill(s).`) : warn("No new skills installed (already present or hub unreachable)."));
    return;
  }

  // Search & install.
  const q = (await promptText("Search skills.sh")).trim();
  if (!q) return;
  let hits;
  try { hits = await searchHub(q); }
  catch (e: any) { console.log(warn(`Search failed: ${e?.message ?? e}`)); return; }
  if (!hits.length) { console.log(warn("No skills found.")); return; }
  const opts = [
    ...hits.slice(0, 30).map((h) => ({ label: `${h.name} — ${h.source}` })),
    { label: "Skip" },
  ];
  const pick = await promptRadio("Install which skill?", opts, opts.length - 1, true);
  if (pick.cancelled || pick.selected === opts.length - 1) return;
  const hit = hits[pick.selected];
  const res = await install(hit.id);
  console.log(res.ok ? ok(`Installed "${hit.name}".`) : warn(res.error ?? "Install failed."));
}

async function sectionMCP(config: any) {
  header("MCP Tools");
  const names = Object.keys(config.mcpServers ?? {});
  if (await askReconfigure("MCP servers", names.length > 0, names.length > 0 ? `${names.length} server(s)` : undefined)) {
    console.log(info("Add servers in config.json → mcpServers."));
  }
}

function printSummary(config: any) {
  header("Setup Summary");
  const d = luckyDir();
  const checks: Array<[string, boolean, string?]> = [
    ["Model", !!config.defaults?.model?.primary, config.defaults?.model?.primary],
    ["Persona", existsSync(join(d, "characters", "lucky", "persona.json"))],
    ["TTS", true, config.tts?.provider ?? "edge"],
    ["Memory", existsSync(join(d, "workspaces", "memory"))],
    ["Knowledge", existsSync(join(d, "knowledge", "lucky", "facts.json"))],
    ["Skills", existsSync(join(d, "workspaces", "skills"))],
    ["MCP", Object.keys(config.mcpServers ?? {}).length > 0, `${Object.keys(config.mcpServers ?? {}).length} server(s)`],
  ];
  const avail = checks.filter(([, v]) => v).length;
  console.log(info(`${avail}/${checks.length} configured:\n`));
  for (const [name, isOk, detail] of checks) {
    const suffix = detail ? ` (${detail})` : "";
    console.log(`  ${isOk ? ok(`${name}${suffix}`) : fail(`${name}${suffix}`)}`);
  }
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
        await sectionModel(config);
        await sectionPersona(config);
        await sectionTTS(config);
        await sectionMemory(config);
        await sectionKnowledge(config);
        await sectionSkills(config);
        await sectionMCP(config);
        printSummary(config);
      }
      await setup();
      await awaitAllPhases();
      process.exit(0);
    });
}
