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
import { existsSync, readFileSync } from "fs";
import { join } from "path";

// ── Hermes curses_radiolist parity: Ink single-select with ●/○ ────────
function RadioList({ title, options, defaultIndex, onDone }: {
  title: string;
  options: Array<{ label: string; status?: "ok" | "fail" }>;
  defaultIndex: number;
  onDone: (r: { selected: number; cancelled: boolean }) => void;
}): React.ReactElement {
  const { exit } = useApp();
  const [idx, setIdx] = useState(defaultIndex);
  useInput((_c, key) => {
    if (key.upArrow) setIdx((i) => (i - 1 + options.length) % options.length);
    else if (key.downArrow) setIdx((i) => (i + 1) % options.length);
    else if (key.return || _c === " ") { exit(); onDone({ selected: idx, cancelled: false }); }
    else if (key.escape) { exit(); onDone({ selected: defaultIndex, cancelled: true }); }
  });
  return (
    <Box flexDirection="column">
      <Text bold color="yellow">{title}</Text>
      <Text> </Text>
      <Text dimColor>{"  ↑↓ navigate  ENTER/SPACE select  ESC cancel"}</Text>
      <Text> </Text>
      {options.map((opt, i) => {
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

function TextInput({ question, def, onDone }: {
  question: string; def?: string; onDone: (v: string) => void;
}): React.ReactElement {
  const { exit } = useApp();
  const [val, setVal] = useState("");
  useInput((char, key) => {
    if (key.return) { exit(); onDone(val.trim() || def || ""); }
    else if (key.escape) { exit(); onDone(def ?? ""); }
    else if (key.backspace || key.delete) setVal((v) => v.slice(0, -1));
    else if (char && !key.ctrl && !key.meta) setVal((v) => v + char);
  });
  return (
    <Box flexDirection="column">
      <Text bold color="yellow">{`  ${question}${def ? ` [${def}]` : ""}:`}</Text>
      <Box marginTop={1}><Text color="green">  → </Text><Text>{val || "▎"}</Text></Box>
      <Text dimColor>{"  Enter=confirm  Esc=default"}</Text>
    </Box>
  );
}

async function promptRadio(title: string, options: Array<{ label: string; status?: "ok" | "fail" }>, def: number) {
  return new Promise<{ selected: number; cancelled: boolean }>((resolve) => {
    const { unmount } = inkRender(<RadioList title={title} options={options} defaultIndex={def} onDone={(r) => { unmount(); resolve(r); }} />);
  });
}
async function promptText(question: string, def?: string) {
  return new Promise<string>((resolve) => {
    const { unmount } = inkRender(<TextInput question={question} def={def} onDone={(v) => { unmount(); resolve(v); }} />);
  });
}

// ── Hermes cli_output.py print helpers (verbatim colour/prefix) ───────
const C = { reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m", red: "\x1b[31m", green: "\x1b[32m", yellow: "\x1b[33m", magenta: "\x1b[35m", cyan: "\x1b[36m" };
const ok = (s: string) => `${C.green}✓ ${s}${C.reset}`;
const fail = (s: string) => `${C.red}✗ ${s}${C.reset}`;
const info = (s: string) => `${C.dim}  ${s}${C.reset}`;
const header = (s: string) => console.log(`\n${C.magenta}${C.bold}◆ ${s}${C.reset}`);

/** Hermes setup.py box parity: a ruled box with a centred title in the given
 *  colour — the wizard header (magenta) and the completion card (green). */
function drawBox(title: string, color: string, width = 59): void {
  const inner = width - 2;
  const mid = `${color}${C.bold}│${title.padStart(Math.floor((inner + title.length) / 2)).padEnd(inner)}│${C.reset}`;
  console.log(`\n${color}${C.bold}┌${"─".repeat(inner)}┐${C.reset}`);
  console.log(mid);
  console.log(`${color}${C.bold}└${"─".repeat(inner)}┘${C.reset}`);
}

/** Show ✓/✗ status, then offer reconfigure/skip. Returns true if reconfigure. */
async function askReconfigure(label: string, configured: boolean, detail?: string): Promise<boolean> {
  console.log(configured ? ok(`${label}${detail ? ` (${detail})` : ""}`) : fail(label));
  const r = await promptRadio(`${label} configured?`, [
    { label: "Reconfigure", status: configured ? "ok" : "fail" },
    { label: "Skip" },
  ], configured ? 1 : 0);
  return !r.cancelled && r.selected === 0;
}

// ── Sections ──────────────────────────────────────────────────────────
const luckyDir = () => getLuckyDir();

async function sectionModel(config: any) {
  header("Model & Provider");
  const cur = config.defaults?.model?.primary ?? "";
  if (await askReconfigure("Model", !!cur, cur)) {
    console.log(info("Format: provider/modelId (e.g. minimax/MiniMax-M2.7)"));
    const input = await promptText("Model", cur);
    if (input && input !== cur) {
      if (!config.defaults) config.defaults = {};
      if (!config.defaults.model) config.defaults.model = {};
      config.defaults.model.primary = input;
      writeConfig(config);
      console.log(ok(`Model set to: ${input}`));
    }
  }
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

async function sectionSkills(_config: any) {
  header("Skills");
  const d = join(luckyDir(), "workspaces", "skills");
  let n = 0;
  if (existsSync(d)) { try { const { readdirSync } = require("fs"); n = readdirSync(d, { withFileTypes: true }).filter((x: any) => x.isDirectory()).length; } catch {} }
  if (await askReconfigure("Skills", n > 0, n > 0 ? `${n} installed` : undefined)) {
    console.log(info("Skills install on first use."));
  }
}

async function sectionMCP(config: any) {
  header("MCP Tools");
  const names = Object.keys(config.mcpServers ?? {});
  if (await askReconfigure("MCP servers", names.length > 0, names.length > 0 ? `${names.length} server(s)` : undefined)) {
    console.log(info("Add servers in config.json → mcpServers."));
  }
}

async function sectionPermissions(config: any) {
  header("Permissions");
  const p = join(luckyDir(), "permissions.json");
  const mode = config.permissions?.defaultMode ?? "default";
  if (await askReconfigure("Permission store", existsSync(p), `mode=${mode}`)) {
    const modes = ["default", "plan", "accept-edits", "bypass-permissions"];
    const r = await promptRadio("Default permission mode", modes.map((m) => ({ label: m, status: m === mode ? ("ok" as const) : undefined })), modes.indexOf(mode));
    if (!r.cancelled) {
      if (!config.permissions) config.permissions = {};
      config.permissions.defaultMode = modes[r.selected];
      writeConfig(config);
      console.log(ok(`Mode: ${modes[r.selected]}`));
    }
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
    ["Permissions", existsSync(join(d, "permissions.json"))],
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
        await sectionPermissions(config);
        printSummary(config);
      }
      await setup();
      await awaitAllPhases();
      process.exit(0);
    });
}
