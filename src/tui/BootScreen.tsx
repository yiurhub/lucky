// Boot animation — the "SIGNAL" design system.
//
// ANIMATION = GLYPH MORPH. Each cell picks its glyph from a sequence
// indexed by (cell + frame), so the strip's SHAPE transforms every tick
// — not just its colour or a moving marker. `travel(seq, i, frame)` is
// the shared driver; each phase owns a distinct morph sequence + layout.
//
//   • ENGINE  — one 80ms global tick; tri(frame, range) for back-and-
//     forth position, travel(seq, i, frame) for per-cell glyph morph.
//   • PALETTE — hueHex(hue) at a fixed S/L → one harmonious spectrum.
//   • STATE   — global:  done → #22c55e (green, KEEPS MORPHING),  fail →
//     #ef4444 frozen ✗ (terminal — a failure must not look "busy").
//     The phase hue shows only while loading; read STATE by colour,
//     IDENTITY by morph.
//   • PROGRESS — a phase with sub-rows (skills/MCP/memory) drives its
//     strip from REAL sub-row resolution (done/total); others time-based.
//
// BOUNDARY STATES (uniform):  start (morph floor, alive at once),  load
// (accent, vis-scaled),  ok (green, full, still morphing),  fail (red ✗).
//
// Strips return Cell[] so the smoke test prints ACTUAL frames — and at
// multiple frames, so the morph is provably a shape change.
import React from "react";
import { Box, Text } from "ink";
import { Logo } from "./components/logo.js";
import { PHASE_MIN_VISUAL_MS } from "@/utils/logger.js";

const W = 18;
const DONE = "#22c55e";
const FAIL = "#ef4444";
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

// ── Morph sequences — the shapes each phase transforms through ────────
const SEQ = {
  dens: ["░", "▒", "▓", "█"],            // rising density (extraction)
  wave: ["▒", "▓", "█", "▓"],            // density oscillation (scanning)
  eq:   ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"], // equaliser height
  node: ["○", "◐", "◑", "●"],           // node fill phase
  hot:  ["◉", "◎", "◉", "●"],           // hot-node flicker
  chk:  ["▚", "▞"],                      // checker toggle (compress)
  wire: ["▒", "▓", "▒", "░"],           // wire shimmer (connecting)
  dot:  ["·", "•"],                      // pending flicker
  ptr:  ["▼", "▽"],                      // pointer pulse
  beam: ["▸", "▶", "▸", "»"],           // scan head
};
/** Traveling morph: cell `i` shows seq[(i + frame) % len] — the pattern
 *  slides AND each cell changes glyph as frame advances. Pure shape
 *  animation. */
function travel(seq: string[], i: number, frame: number): string {
  return seq[(((i + frame) % seq.length) + seq.length) % seq.length];
}
/** Glyph at phase p (0..1) through a sequence — for height/density maps. */
function at(seq: string[], p: number): string {
  return seq[clamp(Math.round(p * (seq.length - 1)), 0, seq.length - 1)];
}

export type Done = "ok" | "fail" | undefined;
export interface Cell { ch: string; color?: string; dim?: boolean; bold?: boolean }
export type Strip = (frame: number, vis: number, done: Done) => Cell[];
type StripFactory = (hue: number) => Strip;

const C = (ch: string, color?: string, dim = false, bold = false): Cell => ({ ch, color, dim, bold });
function tri(frame: number, range: number): number {
  if (range <= 0) return 0;
  const cycle = range * 2;
  const m = frame % cycle;
  return m <= range ? m : cycle - m;
}
function col(done: Done, accent: string): string { return done === "ok" ? DONE : accent; }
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
function failCells(): Cell[] {
  const mid = Math.floor(W / 2);
  return Array.from({ length: W }, (_, i) => i === mid ? C("✗", FAIL, false, true) : C("─", undefined, true));
}

// ── The 9 morph primitives ────────────────────────────────────────────

/** filesystem — a density wave ▒▓█▓ traveling across the filled region;
 *  indeterminate (indexing has no known ratio). Bright morphing frontier. */
const fill: StripFactory = (hue) => { const hx = hueHex(hue); return (frame, vis, done) => {
  if (done === "fail") return failCells();
  const c = col(done, hx);
  const filled = Math.max(1, Math.round(vis * W));
  return Array.from({ length: W }, (_, i) => {
    if (i >= filled) return C("░", undefined, true);
    if (i === filled - 1) return C(travel(["█", "▓", "█", "▒"], i, frame), c);
    return C(travel(SEQ.wave, i, frame), c);
  });
}; };

/** skills — DETERMINATE extraction: cells morph ░▒▓█ as the boundary
 *  passes (one-way transform), driven by real sub-row progress. The
 *  seam actively morphs; extracted cells carry a slow completion wave.
 *  Climbs to 100% then turns green (still morphing). */
const extract: StripFactory = (hue) => (frame, vis, done) => {
  if (done === "fail") return failCells();
  const front = Math.min(Math.round(vis * W), W - 1);
  return Array.from({ length: W }, (_, i) => {
    if (i > front) return C(travel(["░", "░", "▒", "░"], i, frame), undefined, true);
    if (i === front) return C(at(SEQ.dens, (frame % 6) / 5), done === "ok" ? DONE : hueHex(hue));
    const t = i / Math.max(1, W - 1);
    const g = travel(["█", "▓", "█", "█"], i, Math.floor(frame / 2));
    return C(g, done === "ok" ? DONE : hueHex(hue + 40 * t));
  });
};

/** MCP — connection: solid █ client/server nodes; the wire morphs
 *  ▒▓░ (shimmer) as it grows inward from both ends and a ●◉◎ signal
 *  pulse travels along. Fully connected (done) → the wire holds a solid
 *  morphing shimmer in green. */
const link: StripFactory = (hue) => { const hx = hueHex(hue); return (frame, vis, done) => {
  if (done === "fail") return failCells();
  const c = col(done, hx);
  const inner = W - 2;
  const half = Math.floor(inner / 2);
  const lit = Math.round(vis * half);
  const pulse = tri(frame, inner - 1);
  const cells: Cell[] = [C("█", c)];
  for (let i = 0; i < inner; i++) {
    const connected = i < lit || (inner - 1 - i) < lit;
    if (i === pulse) cells.push(C(travel(SEQ.hot, i, frame), c));
    else if (connected) cells.push(C(travel(SEQ.wire, i, frame), c));
    else cells.push(C(travel(SEQ.dot, i, frame), undefined, true));
  }
  cells.push(C("█", c));
  return cells;
}; };

/** memory — a ██ blob that BREATHES (width oscillates) and patrols a ░
 *  track; its edges morph ▒▓. Shape (extent + edges) changes per frame. */
const glide: StripFactory = (hue) => { const hx = hueHex(hue); return (frame, vis, done) => {
  if (done === "fail") return failCells();
  const c = col(done, hx);
  const range = Math.max(2, Math.round(vis * (W - 4)));
  const pos = tri(frame, range);
  const bw = 2 + (tri(frame, 3) >= 2 ? 1 : 0); // breathes 2↔3
  return Array.from({ length: W }, (_, i) => {
    if (i >= pos && i < pos + bw) {
      const edge = i === pos || i === pos + bw - 1;
      return C(edge ? travel(["▒", "▓", "▒"], i, frame) : "█", c);
    }
    return C("░", undefined, true);
  });
}; };

/** knowledge — a morphing scan head ▸▶» running L↔R along a ─ baseline,
 *  trailing a brief brightened cell that morphs ─▒▓. */
const sweep1: StripFactory = (hue) => { const hx = hueHex(hue); return (frame, vis, done) => {
  if (done === "fail") return failCells();
  const c = col(done, hx);
  const head = tri(frame, Math.max(2, Math.round(vis * (W - 1))));
  return Array.from({ length: W }, (_, i) => {
    const d = head - i;
    if (d === 0) return C(travel(SEQ.beam, i, frame), c);
    if (d === 1) return C(travel(["▓", "▒", "▓", "─"], i, frame), c);
    return C("─", undefined, true);
  });
}; };

/** agent — node graph; nodes morph ○◐◑● as they activate (by vis), a
 *  hot ◉◎ node patrols. Every node changes shape each tick. */
const nodes: StripFactory = (hue) => { const hx = hueHex(hue); return (frame, vis, done) => {
  if (done === "fail") return failCells();
  const c = col(done, hx);
  const n = Math.floor((W + 1) / 2);
  const lit = Math.round(vis * n);
  const hot = frame % n;
  return Array.from({ length: W }, (_, i) => {
    if (i % 2 === 0) {
      const k = Math.floor(i / 2);
      if (k === hot) return C(travel(SEQ.hot, k, frame), c);
      if (k < lit) return C(travel(SEQ.node, k, frame), c);
      return C(travel(["○", "◌", "○", "○"], k, frame), undefined, true);
    }
    return C("─", c, true);
  });
}; };

/** scheduler — a ·: tick axis; armed ticks morph ·•, and a ▼▽ pointer
 *  pulses across. Cells change glyph each frame. */
const ticks: StripFactory = (hue) => { const hx = hueHex(hue); return (frame, vis, done) => {
  if (done === "fail") return failCells();
  const c = col(done, hx);
  const lit = Math.round(vis * W);
  const ptr = tri(frame, W - 1);
  return Array.from({ length: W }, (_, i) => {
    if (i === ptr) return C(travel(SEQ.ptr, i, frame), c);
    if (i < lit) return C(i % 2 === 0 ? travel(SEQ.dot, i, frame) : travel(["·", "·", ":", "·"], i, frame), c);
    return C(i % 2 === 0 ? "·" : ":", undefined, true);
  });
}; };

/** live2d — unzip: the expand boundary sweeps; the compressed side
 *  toggles ▚▞ and the expanded side carries █░ with a shimmer. The
 *  checkerboard visibly flips each frame. */
const unzip: StripFactory = (hue) => { const hx = hueHex(hue); return (frame, vis, done) => {
  if (done === "fail") return failCells();
  const c = col(done, hx);
  const pos = tri(frame, Math.max(2, Math.round(vis * (W - 1))));
  return Array.from({ length: W }, (_, i) => {
    if (i < pos) return i % 2 === 0 ? C("█", c) : C(travel(["░", "▒", "░", "▓"], i, frame), c, true);
    return C(travel(SEQ.chk, i, frame), c, true);
  });
}; };

/** TTS — symmetric equaliser; each cell's height morphs ▁▂▃▄▅▆▇█ as the
 *  peak sways. The canonical shape morph. */
const peak: StripFactory = (hue) => { const hx = hueHex(hue); return (frame, vis, done) => {
  if (done === "fail") return failCells();
  const c = col(done, hx);
  const amp = Math.max(0.25, vis);
  const center = W / 2 + Math.sin(frame * 0.45) * (W / 3);
  return Array.from({ length: W }, (_, i) => {
    const d = Math.abs(i - center);
    const h = Math.max(0, 1 - d / (W / 2));
    const lvl = clamp(Math.round(h * amp * (SEQ.eq.length - 1)), 0, SEQ.eq.length - 1);
    return C(SEQ.eq[lvl], c);
  });
}; };

// ── Per-phase registry ────────────────────────────────────────────────
const REGISTRY: Record<string, { hue: number; factory: StripFactory }> = {
  filesystem: { hue: 198, factory: fill },
  skills:     { hue: 46,  factory: extract },
  "MCP tools":{ hue: 22,  factory: link },
  memory:     { hue: 268, factory: glide },
  knowledge:  { hue: 152, factory: sweep1 },
  agent:      { hue: 330, factory: nodes },
  scheduler:  { hue: 168, factory: ticks },
  live2d:     { hue: 296, factory: unzip },
  TTS:        { hue: 350, factory: peak },
};
const DEFAULT_HUE = 190;
function resolve(label: string): { hue: number; strip: Strip } {
  const entry = REGISTRY[label] ?? (() => {
    const prefix = Object.keys(REGISTRY).find((k) => label.startsWith(k));
    return prefix ? REGISTRY[prefix] : { hue: DEFAULT_HUE, factory: fill };
  })();
  return { hue: entry.hue, strip: entry.factory(entry.hue) };
}
export function animFor(label: string): { hex: string; strip: Strip } {
  const { hue, strip } = resolve(label);
  return { hex: hueHex(hue), strip };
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
export function cellsToText(cells: Cell[]): string {
  return cells.map((c) => c.ch).join("");
}
function progressCells(ratio: number, hue: number): Cell[] {
  const filled = Math.round(clamp(ratio, 0, 1) * W);
  return Array.from({ length: W }, (_, i) => {
    if (i >= filled) return C("░", undefined, true);
    const t = i / Math.max(1, W - 1);
    return C("█", hueHex(hue + 40 * t));
  });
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
}

export function BootScreen({ phases, frame, logs = [] }: BootScreenProps): React.ReactElement {
  const now = Date.now();
  const rows: React.ReactElement[] = [];
  for (const [, p] of phases) {
    const { hue, strip } = resolve(p.label);
    const done: Done = p.done ? (p.done.ok ? "ok" : "fail") : undefined;
    let vis: number;
    if (done) vis = 1;
    else if (p.subs.size > 0) {
      const resolved = [...p.subs.values()].filter((s) => s.state !== "run").length;
      vis = resolved / p.subs.size;
    } else {
      vis = clamp((now - p.started) / PHASE_MIN_VISUAL_MS, 0, 1);
    }
    const labelColor = done === "fail" ? FAIL : hueHex(hue);
    const suffix = p.done
      ? p.done.summary ?? (p.done.ms >= 200 ? `${p.done.ms}ms` : undefined)
      : p.subs.size > 0
        ? `${Math.round(vis * 100)}%`
        : p.detail;
    rows.push(
      <Box key={`p:${p.label}`} flexDirection="column">
        <Box>
          <Text bold color={labelColor}>{p.label.padEnd(13)}</Text>
          <Text>{"  "}</Text>
          {renderCells(strip(frame, vis, done))}
          {suffix ? <Text dimColor>{"  " + suffix}</Text> : null}
        </Box>
        {p.subs.size > 0 ? (
          <Box flexDirection="column" marginLeft={2}>
            {[...p.subs.values()].map((s) => {
              const sDone: Done = s.state === "ok" ? "ok" : s.state === "fail" ? "fail" : undefined;
              const cells = s.state === "run" && s.ratio !== undefined
                ? progressCells(s.ratio, hue)
                : strip(frame, vis, sDone);
              return (
                <Box key={`s:${p.label}/${s.label}`}>
                  <Text dimColor>{s.label.padEnd(11)}{"  "}</Text>
                  {renderCells(cells)}
                  {s.detail ? <Text dimColor>{"  " + s.detail}</Text> : null}
                </Box>
              );
            })}
          </Box>
        ) : null}
      </Box>,
    );
  }
  if (logs.length > 0) {
    rows.push(<Box key="logs:spacer" height={1} />);
    rows.push(<Box key="logs:head"><Text dimColor>{"  ── log ──"}</Text></Box>);
    for (const l of logs) {
      const tag = l.tag ? <Text dimColor>{`[${l.tag}] `}</Text> : null;
      rows.push(
        <Box key={`log:${l.t}:${l.text}`}>
          <Text>{tag}<Text dimColor>{l.text}</Text></Text>
        </Box>,
      );
    }
  }
  return <Box flexDirection="column">{rows}</Box>;
}

export function BootBanner(): React.ReactElement {
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Logo />
    </Box>
  );
}
