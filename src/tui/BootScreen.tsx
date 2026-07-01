// Boot animation — Ink React component. The renderer mounts on the
// alt-screen so Windows Terminal / PowerShell ConPTY handles cursor
// positioning natively (bare ANSI cursor-up + clear-EOL trips ConPTY's
// batched-write optimisation and the user sees blank lines on
// `lucky serve`). The parent unmounts this once every phase has
// resolved so the "ready" summary card lands on the main screen buffer.
//
// Two motion axes per phase, so concurrent phases never look identical:
//   vis   — 0..1 visual progress, = clamp(elapsed / PHASE_MIN_VISUAL_MS).
//           Drives PROGRESSIVE animations (fill bar, block build, node
//           graph, timeline, connect handshake, scan beam): the shape
//           literally fills cell-by-cell from left to right, so even an
//           instant init step plays its loading animation before the
//           done-state lands. (ui-ux-pro-max: never freeze the UI with
//           no feedback; show loading for any op that could read >300ms.)
//   frame — the renderer's monotonic 12fps tick. Drives AMBIENT motion
//           (equaliser bars bobbing, the note hopping) on phases whose
//           nature is a continuous signal rather than a fill.
//
// Each phase's done-state keeps its OWN glyph identity (the equaliser
// settles as a full-height bar, the connect handshake as cli━━━srv, the
// node graph as ●─●─●) instead of collapsing to one generic solid bar,
// so the finished screen still reads as a system of distinct modules.
//
// Header reuses the project-wide <Logo> (single source of truth).
import React from "react";
import { Box, Text } from "ink";
import { Logo } from "./components/logo.js";
import { colors } from "./design/tokens.js";
import { PHASE_MIN_VISUAL_MS } from "@/utils/logger.js";

const W = 18;            // shared strip width — keeps the phase column aligned
const OK = "#22c55e";
const FAIL = "#ef4444";
const BARS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"]; // equaliser height ramp
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

type Done = "ok" | "fail" | undefined;
type Strip = (frame: number, vis: number, done: Done) => React.ReactElement;

/** True only once a phase is both finished AND played its visual floor —
 *  gates the transition from the running animation to the done glyph. */
function settled(vis: number, done: Done): Done | null {
  return done && vis >= 1 ? done : null;
}
function pick(done: Done | null, okColor = OK): string {
  return done === "fail" ? FAIL : okColor;
}

// ── Progressive strips — driven by `vis`, fill cell-by-cell ───────────

/** Cumulative fill bar: `█` grows left→right over a dim `░` bed. */
const fillBar = (accent: string): Strip => (_frame, vis, done) => {
  const s = settled(vis, done);
  if (s) return <Text color={pick(s)} dimColor={s === "fail"}>{"█".repeat(W)}</Text>;
  const filled = Math.round(vis * (W - 1));
  return row(i => i < filled ? <Text color={accent}>█</Text> : <Text dimColor>░</Text>);
};

/** Discrete tile build: □ flip to ■ one at a time as vis advances. */
const blockBuild = (accent: string, n = 9): Strip => (_frame, vis, done) => {
  const s = settled(vis, done);
  if (s) return tiles(n, pick(s), s === "fail");
  const lit = Math.round(vis * n);
  return row(i => i < n ? (i < lit ? <Text color={accent}>■</Text> : <Text dimColor>□</Text>) : <Text>{" "}</Text>);
};

/** Connect handshake: a pulse ● scans back and forth between the
 *  fixed `cli` and `srv` endpoints while the link is unresolved;
 *  on done the whole link goes solid ━. The pulse is frame-driven
 *  (not vis-driven) so a slow connect keeps visibly handshaking
 *  instead of falsely reading as "arrived" the moment vis hits 1. */
const connect = (accent: string): Strip => (frame, vis, done) => {
  const link = W - 8;
  const s = settled(vis, done);
  const cells: React.ReactElement[] = [
    <Text key="cli" bold color={s ? pick(s) : accent}>cli</Text>,
    <Text key="s1"> </Text>,
  ];
  if (s) {
    for (let i = 0; i < link; i++) cells.push(<Text key={"l" + i} color={pick(s)} dimColor={s === "fail"}>━</Text>);
  } else {
    // Triangle-wave sweep 0→link→0 so the pulse bounces cli↔srv.
    const cycle = link * 2;
    const m = frame % cycle;
    const pos = m <= link ? m : cycle - m;
    for (let i = 0; i < link; i++) {
      if (i === pos) cells.push(<Text key={"l" + i} color={accent}>●</Text>);
      else cells.push(<Text key={"l" + i} dimColor>·</Text>);
    }
  }
  cells.push(<Text key="s2"> </Text>);
  cells.push(<Text key="srv" bold color={s ? pick(s) : undefined}>srv</Text>);
  return <Text>{cells}</Text>;
};

/** Node graph: ○ light to ● in sequence along dim links. */
const nodeGraph = (accent: string, n = 7): Strip => (_frame, vis, done) => {
  const s = settled(vis, done);
  const col = s ? pick(s) : accent;
  const lit = s ? n : Math.round(vis * n);
  const cells: React.ReactElement[] = [];
  for (let i = 0; i < n; i++) {
    cells.push(i < lit
      ? <Text key={"n" + i} color={col} dimColor={s === "fail"}>●</Text>
      : <Text key={"n" + i} dimColor>○</Text>);
    if (i < n - 1) cells.push(<Text key={"e" + i} color={col} dimColor={s === "fail"}>─</Text>);
  }
  return <Text>{cells}</Text>;
};

/** Timeline: a ▼ pointer advances, leaving solid ▪ ticks behind it. */
const timeline = (accent: string, n = 9): Strip => (_frame, vis, done) => {
  const s = settled(vis, done);
  const col = s ? pick(s) : accent;
  const pos = Math.round(vis * (n - 1));
  return row(i => {
    if (i >= n) return <Text>{" "}</Text>;
    if (s) return <Text color={col} dimColor={s === "fail"}>▪</Text>;
    if (i === pos) return <Text color={col}>▼</Text>;
    if (i < pos) return <Text color={col}>▪</Text>;
    return <Text dimColor>·</Text>;
  });
};

/** Scan beam: a bright head sweeps L→R leaving a short fading tail;
 *  head position tracks vis. */
const scanBeam = (accent: string): Strip => (_frame, vis, done) => {
  const s = settled(vis, done);
  if (s) return <Text color={pick(s)} dimColor={s === "fail"}>{"█".repeat(W)}</Text>;
  const head = Math.round(vis * (W - 1));
  return row(i => {
    const d = head - i;
    if (d === 0) return <Text color={accent}>█</Text>;
    if (d > 0 && d <= 3) return <Text color={accent}>▒</Text>;
    return <Text dimColor>·</Text>;
  });
};

// ── Ambient strips — driven by `frame`, vis only gates amplitude ──────

/** Audio equaliser: N bars bob on independent sine phases; amplitude
 *  swells with vis so the signal "comes alive" as the phase warms. */
const equaliser = (accent: string, n = 7): Strip => (frame, vis, done) => {
  const s = settled(vis, done);
  if (s) return tiles(n, pick(s), s === "fail");
  const amp = 0.35 + 0.65 * vis;
  return row(i => {
    if (i >= n) return <Text>{" "}</Text>;
    const h = (Math.sin(frame * 0.35 + i * 1.1) + 1) / 2;
    const lvl = clamp(Math.round(h * amp * (BARS.length - 1)), 0, BARS.length - 1);
    return <Text color={accent}>{BARS[lvl]}</Text>;
  });
};

/** Waveform with a bright ♪ hopping along a dim ~ bed; hop range
 *  expands with vis. */
const wave = (accent: string): Strip => (frame, vis, done) => {
  const s = settled(vis, done);
  if (s) return <Text color={pick(s)} dimColor={s === "fail"}>{"~".repeat(W)}</Text>;
  const span = Math.max(1, Math.round(vis * (W - 1)));
  const pos = frame % span;
  return row(i => i === pos ? <Text color={accent}>♪</Text> : <Text dimColor>~</Text>);
};

// ── small render helpers ──────────────────────────────────────────────
function row(cell: (i: number) => React.ReactElement): React.ReactElement {
  const out: React.ReactElement[] = [];
  for (let i = 0; i < W; i++) out.push(<React.Fragment key={i}>{cell(i)}</React.Fragment>);
  return <Text>{out}</Text>;
}
/** A run of `n` solid glyphs (the settled form of tile-based strips). */
function tiles(n: number, color: string, dim: boolean): React.ReactElement {
  const cells: React.ReactElement[] = [];
  for (let i = 0; i < n; i++) cells.push(<Text key={i} color={color} dimColor={dim}>█</Text>);
  for (let i = n; i < W; i++) cells.push(<Text key={i}> </Text>);
  return <Text>{cells}</Text>;
}

// ── Quantified progress bar (sub-row reporting a real 0..1 ratio) ─────
function ProgressBar({ ratio }: { ratio: number }): React.ReactElement {
  const filled = Math.round(clamp(ratio, 0, 1) * W);
  return row(i => i < filled
    ? <Text color={hueHex(Math.round(180 - 40 * (i / Math.max(1, W - 1))), 0.7, 0.6)}>█</Text>
    : <Text dimColor>░</Text>);
}
function hueHex(h: number, s: number, l: number): string {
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

// ── Per-phase registry ────────────────────────────────────────────────
interface PhaseAnim { accent: string; strip: Strip }
const DEFAULT_ANIM: PhaseAnim = { accent: "#5fdce0", strip: fillBar("#5fdce0") };
const ANIMS: Record<string, PhaseAnim> = {
  filesystem: { accent: "#7dd3fc", strip: fillBar("#7dd3fc") },
  memory:     { accent: "#c084fc", strip: equaliser("#c084fc") },
  knowledge:  { accent: "#86efac", strip: scanBeam("#86efac") },
  skills:     { accent: "#fde047", strip: blockBuild("#fde047") },
  "MCP tools":{ accent: "#f97316", strip: connect("#f97316") },
  agent:      { accent: "#a78bfa", strip: nodeGraph("#a78bfa") },
  scheduler:  { accent: "#34d399", strip: timeline("#34d399") },
  TTS:        { accent: "#fb7185", strip: wave("#fb7185") },
};
function animFor(label: string): PhaseAnim {
  if (ANIMS[label]) return ANIMS[label];
  const prefix = Object.keys(ANIMS).find((k) => label.startsWith(k));
  return prefix ? ANIMS[prefix] : DEFAULT_ANIM;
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
  /** Wall-clock ms when the phase started — drives the per-phase visual
   *  progress so an instant finish still plays its animation. */
  started: number;
  done?: { ok: boolean; ms: number; summary?: string };
  subs: Map<number, BootSub>;
}
export interface BootLogLine {
  t: number;
  tag?: string;
  text: string;
}
export interface BootScreenProps {
  phases: Map<symbol, BootPhase>;
  frame: number;
  logs?: BootLogLine[];
}

export function BootScreen({ phases, frame, logs = [] }: BootScreenProps): React.ReactElement {
  const now = Date.now();
  const rows: React.ReactElement[] = [];
  for (const [, p] of phases) {
    const anim = animFor(p.label);
    const done: Done = p.done ? (p.done.ok ? "ok" : "fail") : undefined;
    const vis = clamp((now - p.started) / PHASE_MIN_VISUAL_MS, 0, 1);
    const labelColor = done === "fail" ? FAIL : anim.accent;
    const suffix = p.done
      ? p.done.summary ?? (p.done.ms >= 200 ? `${p.done.ms}ms` : undefined)
      : p.detail;
    rows.push(
      <Box key={`p:${p.label}`} flexDirection="column">
        <Box>
          <Text bold color={labelColor}>{p.label.padEnd(13)}</Text>
          <Text>{"  "}</Text>
          {anim.strip(frame, vis, done)}
          {suffix ? <Text dimColor>{"  " + suffix}</Text> : null}
        </Box>
        {p.subs.size > 0 ? (
          <Box flexDirection="column" marginLeft={2}>
            {[...p.subs.values()].map((s) => {
              const sDone: Done = s.state === "ok" ? "ok" : s.state === "fail" ? "fail" : undefined;
              return (
                <Box key={`s:${p.label}/${s.label}`}>
                  <Text dimColor>{s.label.padEnd(11)}{"  "}</Text>
                  {s.state === "run" && s.ratio !== undefined
                    ? <ProgressBar ratio={s.ratio} />
                    : anim.strip(frame, vis, sDone)}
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

// ── Banner — reuses the project-wide <Logo> ───────────────────────────
export function BootBanner({ subline = "starting up" }: { subline?: string }): React.ReactElement {
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Logo />
      <Box marginTop={1}>
        <Text color={colors.logo.border}>{"  " + subline}</Text>
      </Box>
    </Box>
  );
}
