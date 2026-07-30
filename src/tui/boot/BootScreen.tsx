// Boot animation — per-phase, state-driven.
//
// Each phase maps to a `(i, vis, done, ctx) => {glyph, color?, dim?, bold?}`
// per-cell compute. The shared `makeStrip` primitive handles fail-state
// rendering + per-cell colour application uniformly, so every per-phase
// factory is a tiny spec — pure intent, no boilerplate.
//   skills             sub-glyph + `▌` accent on the loading sub-row
//   MCP tools          wire + `●` pulse pins the connecting server
//   knowledge          scan beam: left `━`, head `▸` slides only forward
//   agent              alternating `─` and lit/unlit `○/●` nodes
//   scheduler          armed `●` ticks + `▶` pointer at the next slot
//   live2d             unzip: extracted `█`, compressed `─`, boundary
//                      moves only forward
//   TTS                equaliser heights driven by vis (peak centred)
//
// State-driven: a fixed vis produces a fixed render. Stable React keys
// keep Ink diffs minimal so the 80ms tick doesn't cursor-flicker.
//
// Symbols use fractional Unicode blocks (`▏▎▍▌▋▊▉█`) for smooth
// leading edges and hairline `─` rules for empty runs; the leading
// filled cell is bold for a neon "tip".
import React from "react";
import { Box, Text, useWindowSize } from "ink";
import { Logo } from "@/tui/components/logo.js";
import { Spinner } from "@/tui/components/Spinner/Spinner.js";
import { PHASE_MIN_VISUAL_MS } from "@/utils/logger.js";

const W = 18;
const SUB = ["▏", "▎", "▍", "▌", "▋", "▊", "▉", "█"];
const EQ  = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
const DONE = "#22c55e";
const FAIL = "#ef4444";
const DIM = "#3f3f46";
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** Per-section reservation when there's room. Strictest (meta only)
 *  is 1 row; the URLs block is 3 rows + 1 spacer; logs tail is variable
 *  but bounded by the trailing 8-line slice. Adaptive layout measures
 *  the live terminal height via useWindowSize and prunes from the
 *  bottom — never silently scrolling sections off — so the screen
 *  never overflows the user's TTY even at 14-row terminals. */
const ROW_LOGO = 1;
const ROW_META = 1;
const ROW_BLANK = 1;
const ROW_HEAD = 1;
const ROW_URLS = 4;
const ROW_LOG_HEAD = 2;
const ROW_PER_PHASE_SUB = 1;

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
  return `#${[r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, "0")).join("")}`;
}
const hueAt = (done: Done, hue: number): string => done === "fail" ? FAIL : done === "ok" ? DONE : hueHex(hue);
const failCells = (): Cell[] => {
  const m = Math.floor(W / 2);
  return Array.from({ length: W }, (_, i) => i === m ? C("✗", FAIL, false, true) : C("─", DIM, true));
};

interface PhaseCtx { subs: { total: number; ok: number; run: number; fail: number } }
interface CellSpec { glyph: string; color?: string; dim?: boolean; bold?: boolean }
type Compute = (i: number, vis: number, done: Done, ctx: PhaseCtx) => CellSpec;
export type Factory = (vis: number, hue: number, done: Done, ctx: PhaseCtx) => Cell[];

// ── Shared primitives ────────────────────────────────────────────────

/** Generic strip: runs `compute` once per cell, applies the phase hue
 *  by default (override via `color`), renders fail state uniformly.
 *  Every per-phase factory is built on this. */
function makeStrip(compute: Compute): Factory {
  return (vis, hue, done, ctx) => {
    if (done === "fail") return failCells();
    const def = hueAt(done, hue);
    return Array.from({ length: W }, (_, i) => {
      const { glyph, color, dim, bold } = compute(i, vis, done, ctx);
      return C(glyph, color ?? def, !!dim, !!bold);
    });
  };
}

/** Sub-glyph fractional fill (1/8 → 8/8 per cell). Used by fill +
 *  gradient bars. `colorAt(i)` decides each cell's hue. */
function subFill(vis: number, done: Done, colorAt: (i: number) => string): Cell[] {
  if (done === "fail") return failCells();
  const total = W * 8;
  const filled = clamp(vis, 0, 1) * total;
  return Array.from({ length: W }, (_, i) => {
    const lo = i * 8, hi = lo + 8;
    if (filled >= hi) return C("█", colorAt(i), false, true);
    if (filled <= lo) return C("─", DIM, true);
    return C(SUB[clamp(Math.round(filled - lo), 1, 7)], colorAt(i));
  });
}

// ── Per-phase factories (each is just the per-cell intent) ───────────

const subBar: Factory = (vis, hue, done, _ctx) => subFill(vis, done, () => hueAt(done, hue));
const subRatioBar: Factory = (vis, hue) => subFill(vis, undefined, (i) => hueHex(hue + 40 * i / (W - 1)));

const skillsBar: Factory = (vis, hue, done, ctx) => {
  const cells = subBar(vis, hue, done, ctx);
  if (done === undefined && ctx.subs.run > 0) {
    cells[Math.min(W - 1, Math.floor(clamp(vis, 0, 1) * W))] = C("▌", hueAt(done, hue), false, true);
  }
  return cells;
};

const mcpBar: Factory = makeStrip((i, vis, _done, ctx) => {
  if (i === 0 || i === W - 1) return { glyph: "█", bold: true };
  const j = i - 1, inner = W - 2, half = Math.floor(inner / 2);
  const lit = ctx.subs.total > 0
    ? clamp(ctx.subs.ok + (ctx.subs.run > 0 ? 0.5 : 0), 0, inner / 2)
    : clamp(vis * (inner / 2), 0, inner / 2);
  if (j === half && ctx.subs.run > 0 && lit < half) return { glyph: "●", bold: true };
  return (j < Math.floor(lit) || inner - 1 - j < Math.floor(lit))
    ? { glyph: "─" } : { glyph: "·", dim: true, color: DIM };
});

const knowledgeBar: Factory = makeStrip((i, vis) => {
  const head = Math.min(W - 1, Math.round(vis * (W - 1)));
  return i < head  ? { glyph: "━" }
       : i === head ? { glyph: "▸", bold: true }
       :              { glyph: "─", dim: true, color: DIM };
});

const agentBar: Factory = makeStrip((i, vis) => {
  if (i % 2 !== 0) return { glyph: "─", dim: true, color: DIM };
  const k = Math.floor(i / 2);
  const n = Math.floor((W + 1) / 2);
  const lit = Math.round(vis * n);
  return k < lit ? { glyph: "●", bold: k === lit - 1 } : { glyph: "○", dim: true, color: DIM };
});

const schedulerBar: Factory = makeStrip((i, vis, _done, ctx) => {
  const ptr = Math.min(W - 1, Math.round(vis * (W - 1)));
  const lit = clamp(ctx.subs.ok, 0, W);
  return i < lit ? { glyph: i % 2 === 0 ? "●" : "·", bold: true }
       : i === ptr && i >= lit ? { glyph: "▶", bold: true }
       :                          { glyph: "·", dim: true, color: DIM };
});

const unzipBar: Factory = makeStrip((i, vis) => {
  const pos = Math.min(W, Math.round(vis * W));
  return i < pos ? { glyph: "█", bold: true } : { glyph: "─", dim: true, color: DIM };
});

const ttsBar: Factory = makeStrip((i, vis) => {
  const amp = clamp(vis, 0.2, 1);
  const lvl = clamp(Math.round((1 - Math.abs(i - (W - 1) / 2) / ((W - 1) / 2)) * amp * (EQ.length - 1)), 0, EQ.length - 1);
  return { glyph: EQ[lvl], bold: lvl >= EQ.length - 2 };
});

// ── Registry ─────────────────────────────────────────────────────────
export const REGISTRY: Record<string, { hue: number; factory: Factory }> = {
  filesystem: { hue: 198, factory: subBar },
  skills:     { hue: 46,  factory: skillsBar },
  "MCP tools":{ hue: 22,  factory: mcpBar },
  memory:     { hue: 268, factory: subBar },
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
    return prefix ? REGISTRY[prefix] : { hue: DEFAULT_HUE, factory: subBar };
  })();
}

// ── Boot data shape ──────────────────────────────────────────────────
export interface BootSub { label: string; detail?: string; ratio?: number; state: "run" | "ok" | "fail" }
export interface BootPhase {
  label: string; detail?: string; started: number;
  done?: { ok: boolean; ms: number; summary?: string };
  subs: Map<number, BootSub>;
}
export interface BootLogLine { t: number; tag?: string; text: string }
export interface BootScreenProps {
  phases: Map<symbol, BootPhase>; frame: number;
  logs?: BootLogLine[]; meta?: { persona?: string; model?: string; port?: number };
}

function phaseCtx(p: BootPhase): PhaseCtx {
  let ok = 0, run = 0, fail = 0;
  for (const s of p.subs.values()) (s.state === "ok" ? ok++ : s.state === "run" ? run++ : fail++);
  return { subs: { total: p.subs.size, ok, run, fail } };
}
const elapsedSince = (t: number): number => Math.floor((Date.now() - t) / 1000);

/** Status text beside a phase — done → its summary/elapsed, running →
 *  sub-progress or the phase's own detail. Shared by the bar row and
 *  the tree row so the two never disagree on what a phase is doing. */
function phaseSuffix(p: BootPhase, done: Done, ctx: PhaseCtx): string | undefined {
  if (p.done) return p.done.summary ?? (p.done.ms >= 200 ? `${p.done.ms}ms` : undefined);
  if (ctx.subs.total === 0) return p.detail;
  if (ctx.subs.run > 0) {
    const e = elapsedSince(p.started);
    return `${ctx.subs.ok}/${ctx.subs.total} › connecting${e > 2 ? ` (${e}s)` : ""}`;
  }
  if (ctx.subs.fail > 0) return `${ctx.subs.ok}/${ctx.subs.total} ✗`;
  return "ok";
}

const LABEL_W = 13;

function renderCells(cells: Cell[]): React.ReactElement {
  // Per-cell keys keep Ink diffs minimal — without them React
  // remounts every Text on each tick and Ink rewrites cursor
  // sequences for unchanged bars, which looks like scanning.
  return (
    <Text>
      {cells.map((c, i) => (
        <Text key={i} color={c.color} dimColor={c.dim} bold={c.bold}>{c.ch}</Text>
      ))}
    </Text>
  );
}

/** One line whose colour interpolates hueA→hueB across its graphemes —
 *  the same HSL curve the plain-text summary gradient uses (s=0.7), so
 *  the boot headline matches that card's "ready" line exactly. */
function gradientLine(s: string, hueA: number, hueB: number): React.ReactElement {
  const chars = [...s];
  return (
    <Text>
      {chars.map((ch, i) => {
        const t = chars.length === 1 ? 0 : i / (chars.length - 1);
        return <Text key={i} color={hueHex(hueA + (hueB - hueA) * t, 0.7)}>{ch}</Text>;
      })}
    </Text>
  );
}


export function BootScreen({ phases, logs = [], meta }: BootScreenProps): React.ReactElement {
  // Live terminal size drives the per-section visibility cascade below.
  // Falls back to a generous default when stdout isn't a TTY (CI, journald,
  // captured pipes) so the screen still renders all sections normally.
  const { rows: termRows, columns: termCols } = useWindowSize();
  const height = termRows > 0 ? termRows : 30;
  const showMeta = height >= 22;
  const showUrls = height >= 18;
  const showLogs = height >= 14;

  // Width-aware label column: leave room for the bar (W=18) + suffix.
  // Minimum 8 to keep short labels ("live2d") readable.
  const LABEL_W = termCols > 0
    ? Math.max(8, Math.min(20, termCols - W - 8))
    : 13;

  const rows: React.ReactElement[] = [<Logo key="logo" />];

  if (showMeta && meta) {
    const line = [meta.persona && `persona=${meta.persona}`, meta.model && `model=${meta.model}`, meta.port && `port=${meta.port}`].filter(Boolean).join("  ·  ");
    if (line) rows.push(<Text key="meta" dimColor>{`  ${line}`}</Text>);
  }

  // Resolve each phase once — status, hue, bar cells, suffix text, the
  // sub-row context. One resolution drives the headline, the phase row,
  // and its nested sub-rows, so the whole tree stays self-consistent on
  // every notify() re-render.
  const infos: Array<{ p: BootPhase; done: Done; hue: number; ctx: PhaseCtx; suffix?: string; cells: Cell[] }> = [];
  for (const [, p] of phases) {
    const { factory, hue } = resolve(p.label);
    const done: Done = p.done ? (p.done.ok ? "ok" : "fail") : undefined;
    const ctx = phaseCtx(p);
    const vis = done ? 1
      : ctx.subs.total > 0 ? (ctx.subs.ok + ctx.subs.fail) / ctx.subs.total
      : clamp((Date.now() - p.started) / PHASE_MIN_VISUAL_MS, 0, 1);
    infos.push({ p, done, hue, ctx, suffix: phaseSuffix(p, done, ctx), cells: factory(vis, hue, done, ctx) });
  }

  // Headline first: live elapsed while any phase runs, the ready time
  // once all are done. Gradient (140→200) matches the plain-text summary
  // card so the "ready" line's colour doesn't shift between the two.
  const origin = infos.length > 0 ? Math.min(...infos.map((it) => it.p.started)) : Date.now();
  const allDone = infos.length > 0 && infos.every((it) => it.done);
  if (infos.length > 0) {
    rows.push(<Text key="blank"> </Text>);
    const secs = (Date.now() - origin) / 1000;
    const head = allDone ? ` ✓ ready in ${secs.toFixed(1)}s ` : ` ◐ booting… ${Math.floor(secs)}s `;
    rows.push(<Text key="head">{gradientLine(head, 140, 200)}</Text>);
    // Endpoints sit directly under the headline (the ready line once
    // every phase is done) and above the phase tree — actionable
    // takeaway first, load detail below. Skipped on tight terminals —
    // the listener binds before the bg phases settle, so the
    // booting→ready flip never needs to make room for them.
    if (showUrls && meta?.port) {
      const base = `http://localhost:${meta.port}`;
      const link = hueHex(190, 0.7);
      const endpoint = (label: string, path: string, key: string): React.ReactElement => (
        <Box key={key}>
          <Text color={link}>{"  › "}</Text>
          <Text dimColor>{label.padEnd(5)}</Text>
          <Text color={link}>{`${base}${path}`}</Text>
        </Box>
      );
      rows.push(endpoint("docs", "/docs", "urls:docs"));
      rows.push(endpoint("chat", "/api/v1/chat", "urls:chat"));
      rows.push(endpoint("tts", "/api/v1/tts", "urls:tts"));
    }
  }

  // The phase tree renders at its natural size — phases grow into the
  // available space, empty rows below phases are NOT reserved. If the
  // tree exceeds terminal height, Ink's full-frame redraw lets the
  // terminal scroll naturally; we don't impose a clipping box here.
  infos.forEach((info, i) => {
    const { p, done, hue, ctx, suffix, cells } = info;
    const isLast = i === infos.length - 1;
    const cont = isLast ? "   " : "│  ";
    const glyph = done === "ok" ? "✓" : done === "fail" ? "✗" : "◐";
    const glyphColor = done === "ok" ? DONE : done === "fail" ? FAIL : hueHex(hue);
    rows.push(
      <Box key={`p:${p.label}`}>
        <Text dimColor>{isLast ? "└─ " : "├─ "}</Text>
        {done === undefined
          ? <Spinner context="loader" color={hueHex(hue)} />
          : <Text color={glyphColor} bold>{glyph}</Text>}
        <Text bold>{` ${p.label.padEnd(LABEL_W)}`}</Text>
        {renderCells(cells)}
        {suffix ? <Text dimColor>{`  ${suffix}`}</Text> : null}
      </Box>,
    );
    if (p.subs.size > 0) {
      const subs = [...p.subs.values()];
      subs.forEach((s, j) => {
        const sLast = j === subs.length - 1;
        const sDone: Done = s.state === "ok" ? "ok" : s.state === "fail" ? "fail" : undefined;
        const subCells = s.state === "run" && s.ratio !== undefined
          ? subRatioBar(s.ratio, hue, undefined, ctx)
          : subBar(s.state === "ok" ? 1 : 0, hue, sDone, ctx);
        rows.push(
          <Box key={`s:${p.label}:${s.label}`}>
            <Text dimColor>{`${cont}${sLast ? "└─ " : "├─ "}`}</Text>
            <Text dimColor>{s.label.padEnd(LABEL_W + 2)}</Text>
            {renderCells(subCells)}
            {s.detail ? <Text dimColor>{`  ${s.detail}`}</Text> : null}
          </Box>,
        );
      });
    }
  });

  if (showLogs && logs.length > 0) {
    rows.push(<Text key="log:spacer"> </Text>);
    rows.push(<Text key="log:head" dimColor>{"  ── log ──"}</Text>);
    for (const l of logs.slice(-8)) rows.push(
      <Box key={`log:${l.t}:${l.text}`}>
        {l.tag ? <Text dimColor>{`[${l.tag}] `}</Text> : null}
        <Text dimColor>{l.text}</Text>
      </Box>,
    );
  }
  return <Box flexDirection="column">{rows}</Box>;
}