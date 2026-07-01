// Boot animation — "refined terminal neon".
//
// Aesthetic: precise, monochrome-with-one-accent per phase. Filled bars
// use fractional Unicode blocks (`▏▎▍▌▋▊▉█`) so the leading edge fades
// smoothly across 8 sub-units per cell; empty slots are hairline `─`
// rules rather than `░` shading for a cleaner, more "console-native"
// feel. Leading cell is bold (the neon "tip"). Green `#22c55e` on
// completion, frozen `✗` on failure.
//
// Per-phase state-driven factories — none read frame counters. A fixed
// vis produces a fixed render; vis only changes when the underlying
// progress changes. Stable React keys keep Ink diffs minimal so the
// 80ms tick doesn't introduce cursor-redraw flicker.
//
// Per-phase choices match the semantic of the work:
//   filesystem  sub-glyph fill bar (cumulative file scan)
//   skills      sub-glyph fill bar with sub-task count + leading ▌ accent
//   MCP tools   wire between two solid nodes, lit from each end as
//               servers connect, a `●` pulse pins the currently-
//               connecting server (or next pending if none is running)
//   memory      sub-glyph fill bar (smooth cumulative embed)
//   knowledge   scan beam: left of head = scanned (`━`), right =
//               pending (`─`), `▸` head slides only forward with vis
//   agent       node graph: each node `○→●` as vis lights it up
//   scheduler   tick axis: armed `●`, pending `·`, active `▶`
//   live2d      unzip: left of boundary = extracted (`█`), right =
//               compressed (`─`); boundary moves only forward
//   TTS         equaliser heights driven by vis (peak in the centre)
import React from "react";
import { Box, Text } from "ink";
import { Logo } from "./components/logo.js";
import { PHASE_MIN_VISUAL_MS } from "@/utils/logger.js";

const W = 18;                                       // bar cell count
const SUB = ["▏", "▎", "▍", "▌", "▋", "▊", "▉", "█"]; // 1/8 → 8/8 fill
const DONE = "#22c55e";
const FAIL = "#ef4444";
const DIM = "#3f3f46";                              // zinc-700 — empty bars
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export type Done = "ok" | "fail" | undefined;
export interface Cell { ch: string; color?: string; dim?: boolean; bold?: boolean }

const C = (ch: string, color?: string, dim = false, bold = false): Cell => ({ ch, color, dim, bold });
function hueHex(h: number, s = 0.95, l = 0.6): string {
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
function hueFor(done: Done, hue: number): string {
  if (done === "fail") return FAIL;
  if (done === "ok") return DONE;
  return hueHex(hue);
}
function failCells(): Cell[] {
  const mid = Math.floor(W / 2);
  return Array.from({ length: W }, (_, i) => i === mid ? C("✗", FAIL, false, true) : C("─", DIM, true));
}

// ── Bar primitives (state-driven; no frame) ──────────────────────────

/** Sub-glyph fill bar. Total resolution = W*8 sub-units; the boundary
 *  cell rounds to the nearest 1/8th glyph so the leading edge fades
 *  smoothly across one cell. Empty cells are hairline `─` in dim
 *  grey (not `░` — that feels like screen burn-in). Leading cell
 *  is bold for the neon "tip" highlight. */
function subBar(vis: number, hue: number, done: Done): Cell[] {
  if (done === "fail") return failCells();
  const c = hueFor(done, hue);
  const total = W * 8;
  const filled = clamp(vis, 0, 1) * total;
  const cells: Cell[] = [];
  for (let i = 0; i < W; i++) {
    const lo = i * 8;
    const hi = lo + 8;
    if (filled >= hi) cells.push(C("█", c, false, true));
    else if (filled <= lo) cells.push(C("─", DIM, true));
    else {
      const sub = clamp(Math.round(filled - lo), 1, 7);
      cells.push(C(SUB[sub], c));
    }
  }
  return cells;
}

/** A hue gradient bar driven by an explicit sub-row `ratio`. */
function subRatioBar(ratio: number, hue: number): Cell[] {
  const total = W * 8;
  const filled = clamp(ratio, 0, 1) * total;
  const cells: Cell[] = [];
  for (let i = 0; i < W; i++) {
    const lo = i * 8;
    const hi = lo + 8;
    const t = i / Math.max(1, W - 1);
    const c = hueHex(hue + 40 * t);
    if (filled >= hi) cells.push(C("█", c));
    else if (filled <= lo) cells.push(C("─", DIM, true));
    else cells.push(C(SUB[clamp(Math.round(filled - lo), 1, 7)], c));
  }
  return cells;
}

// ── Per-phase semantics ───────────────────────────────────────────────

interface PhaseCtx {
  subs: { total: number; ok: number; run: number; fail: number };
}

/** MCP — wire between two solid endpoints; segments fill in from both
 *  ends as servers connect. A `●` pulse pins the server currently
 *  connecting (or the next pending slot if none is actively in flight). */
function mcpBar(vis: number, hue: number, done: Done, ctx: PhaseCtx): Cell[] {
  if (done === "fail") return failCells();
  const c = hueFor(done, hue);
  const inner = W - 2;
  const lit = ctx.subs.total > 0
    ? clamp(ctx.subs.ok + (ctx.subs.run > 0 ? 0.5 : 0), 0, inner / 2)
    : clamp(vis * (inner / 2), 0, inner / 2);
  const half = Math.floor(inner / 2);
  const cells: Cell[] = [C("█", c, false, true)];
  for (let i = 0; i < inner; i++) {
    const fromLeft = i < Math.floor(lit);
    const fromRight = inner - 1 - i < Math.floor(lit);
    const isConnecting = i === half && ctx.subs.run > 0 && lit < half;
    if (isConnecting) cells.push(C("●", c, false, true));
    else if (fromLeft || fromRight) cells.push(C("─", c));
    else cells.push(C("·", DIM, true));
  }
  cells.push(C("█", c, false, true));
  return cells;
}

/** skills — sub-glyph bar with a bright `▌` accent on the leading
 *  cell when there's a sub-row currently in flight (so you can see
 *  "5 done, the 6th is loading, 12 total" at a glance). */
function skillsBar(vis: number, hue: number, done: Done, ctx: PhaseCtx): Cell[] {
  const cells = subBar(vis, hue, done);
  if (done === undefined && ctx.subs.run > 0) {
    const c = hueFor(done, hue);
    const total = W * 8;
    const filled = clamp(vis, 0, 1) * total;
    const cellIdx = Math.min(W - 1, Math.floor(filled / 8));
    cells[cellIdx] = C("▌", c, false, true);
  }
  return cells;
}

/** knowledge — left of the scan head is scanned (`━`); right is
 *  pending (`─`). Head `▸` slides only forward with vis. When done,
 *  the whole bar is solid `━`. */
function knowledgeBar(vis: number, hue: number, done: Done): Cell[] {
  if (done === "fail") return failCells();
  const c = hueFor(done, hue);
  const head = Math.min(W - 1, Math.round(clamp(vis, 0, 1) * (W - 1)));
  return Array.from({ length: W }, (_, i) => {
    if (done === "ok") return C("━", c);
    if (i < head) return C("━", c);
    if (i === head) return C("▸", c, false, true);
    return C("─", DIM, true);
  });
}

/** agent — alternating nodes/dashes. Each node lights `○→◐→◑→●` as
 *  vis grows past it. Once compiled, every node is `●`. */
function agentBar(vis: number, hue: number, done: Done): Cell[] {
  if (done === "fail") return failCells();
  const c = hueFor(done, hue);
  const n = Math.floor((W + 1) / 2);
  const lit = Math.round(clamp(vis, 0, 1) * n);
  return Array.from({ length: W }, (_, i) => {
    if (i % 2 === 0) {
      const k = Math.floor(i / 2);
      if (k < lit) return C("●", c, false, k === lit - 1);
      return C("○", DIM, true);
    }
    return C("─", c, true);
  });
}

/** scheduler — armed ticks are `●`, pending are `·`, an active `▶`
 *  pointer marks the next-arming slot. */
function schedulerBar(vis: number, hue: number, done: Done, ctx: PhaseCtx): Cell[] {
  if (done === "fail") return failCells();
  const c = hueFor(done, hue);
  const ptr = Math.min(W - 1, Math.round(clamp(vis, 0, 1) * (W - 1)));
  const lit = clamp(ctx.subs.ok, 0, W);
  return Array.from({ length: W }, (_, i) => {
    if (done !== "ok" && i === ptr && i >= lit) return C("▶", c, false, true);
    if (i < lit) return C(i % 2 === 0 ? "●" : "·", c, false, true);
    return C(i % 2 === 0 ? "·" : "·", DIM, true);
  });
}

/** live2d — unzip: left of the boundary is extracted `█`, right is
 *  pending `─`. The boundary moves only forward with vis. On done,
 *  the whole bar is solid `█`. */
function unzipBar(vis: number, hue: number, done: Done): Cell[] {
  if (done === "fail") return failCells();
  const c = hueFor(done, hue);
  const pos = Math.min(W, Math.round(clamp(vis, 0, 1) * W));
  return Array.from({ length: W }, (_, i) => {
    if (i < pos) return C("█", c, false, true);
    if (done === "ok") return C("█", c);
    return C("─", DIM, true);
  });
}

/** TTS — equaliser heights driven by vis (peak in the centre). No
 *  frame cycle — the equaliser shape is the vis shape. */
const EQ = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
function ttsBar(vis: number, hue: number, done: Done): Cell[] {
  if (done === "fail") return failCells();
  const c = hueFor(done, hue);
  const amp = clamp(vis, 0.2, 1);
  const center = (W - 1) / 2;
  return Array.from({ length: W }, (_, i) => {
    const d = Math.abs(i - center);
    const lvl = clamp(Math.round((1 - d / center) * amp * (EQ.length - 1)), 0, EQ.length - 1);
    return C(EQ[lvl], c, false, lvl >= EQ.length - 2);
  });
}

// ── Per-phase registry ────────────────────────────────────────────────
type Factory = (vis: number, hue: number, done: Done, ctx: PhaseCtx) => Cell[];
export const REGISTRY: Record<string, { hue: number; factory: Factory }> = {
  filesystem: { hue: 198, factory: (v, h, d) => subBar(v, h, d) },
  skills:     { hue: 46,  factory: skillsBar },
  "MCP tools":{ hue: 22,  factory: mcpBar },
  memory:     { hue: 268, factory: (v, h, d) => subBar(v, h, d) },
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
    return prefix ? REGISTRY[prefix] : { hue: DEFAULT_HUE, factory: (v, h, d) => subBar(v, h, d) };
  })();
}

// ── Render helpers ────────────────────────────────────────────────────
function renderCells(cells: Cell[]): React.ReactElement {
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
    ].filter(Boolean).join("  ·  ");
    if (line) rows.push(<Text key="meta" dimColor>{`  ${line}`}</Text>);
  }
  rows.push(<Text key="blank"> </Text>);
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
        ? `${ctx.subs.ok}/${ctx.subs.total} ${ctx.subs.run > 0 ? "› connecting" : ""}`.trim()
        : p.detail;
    rows.push(phaseRow(`p:${p.label}`, p.label, cells, suffix));
    if (p.subs.size > 0) {
      for (const [, s] of p.subs) {
        const sDone: Done = s.state === "ok" ? "ok" : s.state === "fail" ? "fail" : undefined;
        const sk = `s:${p.label}:${s.label}`;
        const cells = s.state === "run" && s.ratio !== undefined
          ? subRatioBar(s.ratio, hue)
          : subBar(sDone === "ok" ? 1 : 0, hue, sDone);
        rows.push(subRow(sk, s.label, renderCells(cells), s.detail));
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