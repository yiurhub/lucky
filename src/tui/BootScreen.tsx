// Boot animation — per-phase visualisation.
//
// Each phase owns a state-driven factory: `(vis, done, ctx?) => Cell[]`.
// Factories only read state (vis, sub-row resolution), never the tick
// frame — a fixed vis produces a fixed render. The renderer re-renders
// at 80ms but stable keys keep cells in place; Ink only rewrites the
// chars that actually changed.
//
// Per-phase choices match the semantic of the work — not all bars:
//   filesystem  simple fill bar (cumulative file scan)
//   skills      sub-task count + sub-fill (each skill loads one by one)
//   MCP tools   wire with pulse at next-connecting server
//   memory      embed-count bar with breathing dot on the leading cell
//   knowledge   scan beam (head slides forward with vis)
//   agent       node graph (each node lights up as it compiles)
//   scheduler   tick axis (▸ pointer + armed count)
//   live2d      unzip (compressed/decompressed boundary sweeps forward)
//   TTS         voice count + static equaliser heights
//
// LAYOUT — plain text rows. Logo (its own border is its identity), a
// dim meta line (`persona=… · model=… · port=…`), one row per phase
// (sub-rows beneath their parent), then a `── log ──` divider. No
// boxes, no scan-line breath, no morph cycling.
import React from "react";
import { Box, Text } from "ink";
import { Logo } from "./components/logo.js";
import { PHASE_MIN_VISUAL_MS } from "@/utils/logger.js";

const W = 18;
const DONE = "#22c55e";
const FAIL = "#ef4444";
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export type Done = "ok" | "fail" | undefined;
export interface Cell { ch: string; color?: string; dim?: boolean; bold?: boolean }

const C = (ch: string, color?: string, dim = false, bold = false): Cell => ({ ch, color, dim, bold });
function hueHex(h: number, s = 0.72, l = 0.62): string {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60)       { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else              { r = c; b = x; }
  const to = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, "0");
  return `#${to(r)}${to(g)}${to(b)}`;
}

function hueAt(done: Done, hue: number): string {
  if (done === "fail") return FAIL;
  if (done === "ok") return DONE;
  return hueHex(hue);
}
function failCells(): Cell[] {
  const mid = Math.floor(W / 2);
  return Array.from({ length: W }, (_, i) => i === mid ? C("✗", FAIL, false, true) : C("─", undefined, true));
}

// ── Bar primitives (state-driven; no frame input) ─────────────────────

/** A plain fill bar — used wherever the work is purely cumulative. */
function fillBar(vis: number, hue: number, done: Done): Cell[] {
  if (done === "fail") return failCells();
  const c = hueAt(done, hue);
  const filled = Math.round(clamp(vis, 0, 1) * W);
  return Array.from({ length: W }, (_, i) => i < filled ? C("█", c) : C("░", undefined, true));
}

/** Hue gradient bar driven by an explicit `ratio` (used when a phase
 *  sub-row provides its own progress — e.g. ollama's pull percent). */
function ratioBar(ratio: number, hue: number): Cell[] {
  const filled = Math.round(clamp(ratio, 0, 1) * W);
  return Array.from({ length: W }, (_, i) => {
    if (i >= filled) return C("░", undefined, true);
    const t = i / Math.max(1, W - 1);
    return C("█", hueHex(hue + 40 * t));
  });
}

// ── Per-phase semantics ───────────────────────────────────────────────

/** `ctx` carries sub-row resolution so factories can render the
 *  detail they care about (MCP shows exactly which server is
 *  connecting, skills shows 7/12, etc.) without baking phase-
 *  specific knowledge into the renderer. */
interface PhaseCtx {
  /** sub-row state (skills/MCP/memory register these). */
  subs: { total: number; ok: number; run: number; fail: number };
}

/** MCP — wire between two solid nodes; segments fill in from both
 *  ends as servers connect; a `●` marker pins the one that's
 *  currently connecting (or the next pending slot if none is
 *  actively in flight). On done, the whole wire is solid `━` in
 *  green. */
function mcpBar(vis: number, hue: number, done: Done, ctx: PhaseCtx): Cell[] {
  if (done === "fail") return failCells();
  const c = hueAt(done, hue);
  const inner = W - 2;
  // Lit count: when subs register per-server progress, that's the
  // truth. Falls back to time-based vis when no subs are reported.
  const lit = ctx.subs.total > 0
    ? clamp(ctx.subs.ok + (ctx.subs.run > 0 ? 0.5 : 0), 0, inner / 2)
    : clamp(vis * (inner / 2), 0, inner / 2);
  const half = Math.floor(inner / 2);
  const cells: Cell[] = [C("█", c)];
  for (let i = 0; i < inner; i++) {
    const fromLeft = i < Math.floor(lit);
    const fromRight = inner - 1 - i < Math.floor(lit);
    const isConnecting = i === Math.floor(inner / 2) && ctx.subs.run > 0 && lit < half;
    if (isConnecting) cells.push(C("●", c, false, true));
    else if (fromLeft || fromRight) cells.push(C("━", c));
    else cells.push(C("·", undefined, true));
  }
  cells.push(C("█", c));
  return cells;
}

/** skills — same as a fill bar but with sub-row count visible in the
 *  visual: leading edge has a brief accent `▌` on the last loading
 *  skill so you can see "5 done, 7th in progress, 12 total". */
function skillsBar(vis: number, hue: number, done: Done, ctx: PhaseCtx): Cell[] {
  if (done === "fail") return failCells();
  const c = hueAt(done, hue);
  const cells = fillBar(vis, hue, done);
  if (ctx.subs.run > 0) {
    const edge = Math.round(clamp(vis, 0, 1) * W) - 1;
    if (edge >= 0 && edge < W) cells[edge] = C("▌", c, false, true);
  }
  return cells;
}

/** knowledge — scan head `▸` slides right along a `─` baseline as
 *  vis grows. After all knowledge is loaded, head sits at the end
 *  and the whole baseline is solid `─`. */
function knowledgeBar(vis: number, hue: number, done: Done): Cell[] {
  if (done === "fail") return failCells();
  const c = hueAt(done, hue);
  const head = Math.min(W - 1, Math.round(clamp(vis, 0, 1) * (W - 1)));
  return Array.from({ length: W }, (_, i) => {
    if (i === head && done !== "ok") return C("▸", c, false, true);
    return C("─", done === "ok" ? c : undefined, done !== "ok");
  });
}

/** agent — node graph; nodes `○` light to `●` as vis grows. Once
 *  compiled, every node is `●`. */
function agentBar(vis: number, hue: number, done: Done): Cell[] {
  if (done === "fail") return failCells();
  const c = hueAt(done, hue);
  const n = Math.floor((W + 1) / 2);
  const lit = Math.round(clamp(vis, 0, 1) * n);
  return Array.from({ length: W }, (_, i) => {
    if (i % 2 === 0) {
      const k = Math.floor(i / 2);
      return C(k < lit ? "●" : "○", k < lit ? c : undefined, k >= lit);
    }
    return C("─", c, true);
  });
}

/** scheduler — `▼` pointer slides across `·:·:·` tick axis. As each
 *  timer arms, that tick becomes `•`. */
function schedulerBar(vis: number, hue: number, done: Done, ctx: PhaseCtx): Cell[] {
  if (done === "fail") return failCells();
  const c = hueAt(done, hue);
  const ptr = Math.min(W - 1, Math.round(clamp(vis, 0, 1) * (W - 1)));
  const lit = clamp(ctx.subs.ok, 0, W);
  return Array.from({ length: W }, (_, i) => {
    if (i === ptr && done !== "ok") return C("▼", c, false, true);
    if (i < lit) return C(i % 2 === 0 ? "•" : ":", c);
    return C(i % 2 === 0 ? "·" : ":", undefined, true);
  });
}

/** live2d — unzip: left of the boundary is decompressed `█`, right
 *  is still compressed `▒`. The boundary sweeps rightward with vis. */
function unzipBar(vis: number, hue: number, done: Done): Cell[] {
  if (done === "fail") return failCells();
  const c = hueAt(done, hue);
  const pos = Math.min(W, Math.round(clamp(vis, 0, 1) * W));
  return Array.from({ length: W }, (_, i) =>
    i < pos
      ? C("█", c)
      : C(done === "ok" ? "█" : "▒", done === "ok" ? c : c, false, true),
  );
}

/** TTS — equaliser with per-cell heights DRIVEN BY vis (not frame).
 *  The peak shape morphs only when vis changes, so a constant vis
 *  renders a constant equaliser. */
const EQ = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
function ttsBar(vis: number, hue: number, done: Done): Cell[] {
  if (done === "fail") return failCells();
  const c = hueAt(done, hue);
  const amp = clamp(vis, 0.2, 1);
  const center = (W - 1) / 2;
  return Array.from({ length: W }, (_, i) => {
    const d = Math.abs(i - center);
    const lvl = clamp(Math.round((1 - d / center) * amp * (EQ.length - 1)), 0, EQ.length - 1);
    return C(EQ[lvl], c);
  });
}

// ── Per-phase registry ────────────────────────────────────────────────
type Factory = (vis: number, hue: number, done: Done, ctx: PhaseCtx) => Cell[];
const REGISTRY: Record<string, { hue: number; factory: Factory }> = {
  filesystem: { hue: 198, factory: (v, h, d) => fillBar(v, h, d) },
  skills:     { hue: 46,  factory: skillsBar },
  "MCP tools":{ hue: 22,  factory: mcpBar },
  memory:     { hue: 268, factory: (v, h, d) => fillBar(v, h, d) },
  knowledge:  { hue: 152, factory: knowledgeBar },
  agent:      { hue: 330, factory: agentBar },
  scheduler:  { hue: 168, factory: schedulerBar },
  live2d:     { hue: 296, factory: unzipBar },
  TTS:        { hue: 350, factory: ttsBar },
};
const DEFAULT_HUE = 190;
function resolve(label: string): { hue: number; factory: Factory } {
  return REGISTRY[label] ?? (() => {
    const prefix = Object.keys(REGISTRY).find((k) => label.startsWith(k));
    return prefix ? REGISTRY[prefix] : { hue: DEFAULT_HUE, factory: (v, h, d) => fillBar(v, h, d) };
  })();
}

// ── Render helpers ────────────────────────────────────────────────────
function renderCells(cells: Cell[]): React.ReactElement {
  // Per-cell keys let React reuse existing <Text> nodes on re-render;
  // without them Ink rewrites cursor sequences every tick and the
  // visible effect is a flicker that looks like the bars are
  // scanning back and forth.
  return (
    <Text>
      {cells.map((c, i) => (
        <Text key={i} color={c.color} dimColor={c.dim} bold={c.bold}>{c.ch}</Text>
      ))}
    </Text>
  );
}

// ── Boot phase data shape ─────────────────────────────────────────────
export interface BootSub {
  label: string;
  detail?: string;
  ratio?: number;
  state: "run" | "ok" | "fail";
}
export interface BootPhase {
  label: string;
  detail?: string;
  started: number;
  done?: { ok: boolean; ms: number; summary?: string };
  subs: Map<number, BootSub>;
}
export interface BootLogLine { t: number; tag?: string; text: string }
export interface BootScreenProps {
  phases: Map<symbol, BootPhase>;
  frame: number;
  logs?: BootLogLine[];
  meta?: { persona?: string; model?: string; port?: number };
}

const LABEL_W = 13;
const SUB_LABEL_W = 11;

function phaseRow(key: string, label: string, cells: React.ReactElement, suffix?: string): React.ReactElement {
  return (
    <Box key={key}>
      <Text color="whiteBright" bold>{label.padEnd(LABEL_W)}</Text>
      {cells}
      {suffix ? <Text dimColor>{"  " + suffix}</Text> : null}
    </Box>
  );
}

function subRow(key: string, label: string, cells: React.ReactElement, suffix?: string): React.ReactElement {
  return (
    <Box key={key} marginLeft={2}>
      <Text dimColor>{label.padEnd(SUB_LABEL_W)}</Text>
      {cells}
      {suffix ? <Text dimColor>{"  " + suffix}</Text> : null}
    </Box>
  );
}

function phaseCtxFor(p: BootPhase): PhaseCtx {
  let ok = 0, run = 0, fail = 0;
  for (const s of p.subs.values()) {
    if (s.state === "ok") ok++;
    else if (s.state === "run") run++;
    else fail++;
  }
  return { subs: { total: p.subs.size, ok, run, fail } };
}

export function BootScreen({ phases, logs = [], meta }: BootScreenProps): React.ReactElement {
  const rows: React.ReactElement[] = [<Logo key="logo" />];
  if (meta) {
    const line = [
      meta.persona && `persona=${meta.persona}`,
      meta.model && `model=${meta.model}`,
      meta.port && `port=${meta.port}`,
    ].filter(Boolean).join(" · ");
    if (line) rows.push(<Text key="meta" dimColor>{line}</Text>);
  }
  for (const [, p] of phases) {
    const { factory, hue } = resolve(p.label);
    const done: Done = p.done ? (p.done.ok ? "ok" : "fail") : undefined;
    let vis: number;
    if (done) vis = 1;
    else if (p.subs.size > 0) {
      const resolved = [...p.subs.values()].filter((s) => s.state !== "run").length;
      vis = resolved / p.subs.size;
    } else {
      vis = clamp((Date.now() - p.started) / PHASE_MIN_VISUAL_MS, 0, 1);
    }
    const ctx = phaseCtxFor(p);
    const cells = renderCells(factory(vis, hue, done, ctx));
    const suffix = p.done
      ? p.done.summary ?? (p.done.ms >= 200 ? `${p.done.ms}ms` : undefined)
      : p.subs.size > 0
        ? `${ctx.subs.ok}/${ctx.subs.total} ${ctx.subs.run > 0 ? "(connecting)" : ""}`.trim()
        : p.detail;
    rows.push(phaseRow(`p:${p.label}`, p.label, cells, suffix));
    if (p.subs.size > 0) {
      for (const [, s] of p.subs) {
        const sDone: Done = s.state === "ok" ? "ok" : s.state === "fail" ? "fail" : undefined;
        // Sub-row progress: a sub-row that reports its own ratio gets
        // a tinted gradient bar; otherwise it inherits the parent's
        // hue at the parent's vis. Sub-rows don't run their own scan/
        // connect animation — those are parent-level summaries.
        const sk = `s:${p.label}:${s.label}`;
        const subBar =
          s.state === "run" && s.ratio !== undefined
            ? ratioBar(s.ratio, hue)
            : fillBar(sDone === "ok" ? 1 : 0, hue, sDone);
        rows.push(subRow(sk, s.label, renderCells(subBar), s.detail));
      }
    }
  }
  if (logs.length > 0) {
    rows.push(<Text key="log:spacer"> </Text>);
    rows.push(<Text key="log:head" dimColor>{"  ── log ──"}</Text>);
    for (const l of logs.slice(-8)) {
      rows.push(
        <Box key={`log:${l.t}:${l.text}`}>
          {l.tag ? <Text dimColor>{`[${l.tag}] `}</Text> : null}
          <Text dimColor>{l.text}</Text>
        </Box>,
      );
    }
  }
  return <Box flexDirection="column">{rows}</Box>;
}