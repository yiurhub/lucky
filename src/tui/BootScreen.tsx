// Boot animation — Ink React component. Mounts on the alt-screen so
// Windows Terminal / PowerShell ConPTY handles cursor positioning
// natively (bare ANSI cursor-up + clear-EOL trips ConPTY's batched-
// write optimisation and the user sees blank lines on `lucky serve`).
// The parent unmounts this once every phase has resolved so the
// "ready" summary card lands on the main screen buffer.
//
// STATE BOUNDARIES — each strip handles all four:
//   start  (!done, vis≈0): motion range is at its floor but a hot
//           marker still patrols, so the phase is visibly "coming up".
//   load   (!done, vis→1): motion widens to full width, accent colour.
//   ok     (done=ok):      colour flips to green; motion CONTINUES — a
//           finished module stays alive, never collapses to a static
//           ████████ bar.
//   fail   (done=fail):    motion STOPS on a centred red ✗ over a dim
//           broken line — failure is terminal, it must not pretend to
//           still be working.
//
// `vis` (0..1 = elapsed / floor) only widens the motion's range; it
// never drives a "fill to solid" state. `frame` (the 12fps tick) drives
// the perpetual motion. Header reuses <Logo>.
import React from "react";
import { Box, Text } from "ink";
import { Logo } from "./components/logo.js";
import { PHASE_MIN_VISUAL_MS } from "@/utils/logger.js";

const W = 18;            // shared strip width — keeps the phase column aligned
const OK = "#22c55e";
const FAIL = "#ef4444";
const BARS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"]; // equaliser height ramp
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

type Done = "ok" | "fail" | undefined;
type Strip = (frame: number, vis: number, done: Done) => React.ReactElement;

/** Triangle wave 0→range→0 — drives every strip's position so motion
 *  loops seamlessly with no visible jump. */
function tri(frame: number, range: number): number {
  if (range <= 0) return 0;
  const cycle = range * 2;
  const m = frame % cycle;
  return m <= range ? m : cycle - m;
}
/** Colour for the active part of a running/ok strip: ok→green, else accent.
 *  (fail is handled by failStrip before this is reached.) */
function col(done: Done, accent: string): string {
  return done === "ok" ? OK : accent;
}
/** Terminal failure view — a red ✗ centred on a dim broken line. The
 *  motion stops here so a failure reads as a failure, not as "still
 *  loading". Used by every strip when done === "fail". */
function failStrip(): React.ReactElement {
  const mid = Math.floor(W / 2);
  return row(i => i === mid ? <Text color={FAIL} bold>✗</Text> : <Text dimColor>─</Text>);
}

// ── Strips — one distinct perpetual motion per phase ─────────────────

/** filesystem — a ▓▒░ leading-edge sweeping back and forth; `vis`
 *  widens the sweep range from a short span to the full width. */
const sweep = (accent: string): Strip => (frame, vis, done) => {
  if (done === "fail") return failStrip();
  const c = col(done, accent);
  const pos = tri(frame, Math.max(3, Math.round(vis * (W - 1))));
  return row(i => {
    const d = pos - i;
    if (d === 0) return <Text color={c}>▒</Text>;
    if (d > 0 && d <= 3) return <Text color={c}>▓</Text>;
    return <Text dimColor>░</Text>;
  });
};

/** memory — a dense ██ block gliding back and forth across the track;
 *  `vis` widens the glide range. */
const glide = (accent: string, bw = 2): Strip => (frame, vis, done) => {
  if (done === "fail") return failStrip();
  const c = col(done, accent);
  const pos = tri(frame, Math.max(bw, Math.round(vis * (W - bw))));
  return row(i => (i >= pos && i < pos + bw)
    ? <Text color={c}>█</Text>
    : <Text dimColor>░</Text>);
};

/** knowledge — a ▸ arrow sweeping back and forth along a ─ line;
 *  `vis` widens the sweep range. */
const arrowSweep = (accent: string): Strip => (frame, vis, done) => {
  if (done === "fail") return failStrip();
  const c = col(done, accent);
  const pos = tri(frame, Math.max(2, Math.round(vis * (W - 1))));
  return row(i => i === pos
    ? <Text color={c}>▸</Text>
    : <Text dimColor>─</Text>);
};

/** skills — a flowing dashed line; dash density grows with `vis` and
 *  the pattern scrolls left, so even at full density it keeps moving. */
const dashBuild = (accent: string): Strip => (frame, vis, done) => {
  if (done === "fail") return failStrip();
  const c = col(done, accent);
  const dashLen = clamp(Math.round(vis * 3), 1, 3);
  const period = dashLen + 1;
  return row(i => {
    const k = (((i - frame) % period) + period) % period;
    return k < dashLen ? <Text color={c}>━</Text> : <Text>{" "}</Text>;
  });
};

/** MCP — solid █ endpoints with a pulse ● shuttling between them;
 *  `vis` grows the connected ▒ inward from both ends. */
const link = (accent: string): Strip => (frame, vis, done) => {
  if (done === "fail") return failStrip();
  const c = col(done, accent);
  const inner = W - 2;
  const half = Math.floor(inner / 2);
  const lit = Math.round(vis * half);
  const pulse = tri(frame, inner - 1);
  const cells: React.ReactElement[] = [<Text key="L" color={c}>█</Text>];
  for (let i = 0; i < inner; i++) {
    const connected = i < lit || (inner - 1 - i) < lit;
    if (i === pulse) cells.push(<Text key={i} color={c}>●</Text>);
    else if (connected) cells.push(<Text key={i} color={c}>▒</Text>);
    else cells.push(<Text key={i} dimColor>░</Text>);
  }
  cells.push(<Text key="R" color={c}>█</Text>);
  return <Text>{cells}</Text>;
};

/** agent — graph nodes ○→● lit by `vis`, plus a hot marker ◉ that
 *  patrols the whole row regardless of `vis`, so even a just-started
 *  agent has a node "firing". */
const nodeGraph = (accent: string, n = 7): Strip => (frame, vis, done) => {
  if (done === "fail") return failStrip();
  const c = col(done, accent);
  const lit = Math.round(vis * n);
  const hot = frame % n;
  const cells: React.ReactElement[] = [];
  for (let i = 0; i < n; i++) {
    if (i === hot) cells.push(<Text key={"n" + i} color={c}>◉</Text>);
    else if (i < lit) cells.push(<Text key={"n" + i} color={c}>●</Text>);
    else cells.push(<Text key={"n" + i} dimColor>○</Text>);
    if (i < n - 1) cells.push(<Text key={"e" + i} color={c} dimColor>─</Text>);
  }
  return <Text>{cells}</Text>;
};

/** scheduler — a ·: tick axis armed by `vis` left→right, with a ▼
 *  pointer sweeping back and forth across it. */
const ticks = (accent: string): Strip => (frame, vis, done) => {
  if (done === "fail") return failStrip();
  const c = col(done, accent);
  const lit = Math.round(vis * W);
  const ptr = tri(frame, W - 1);
  return row(i => {
    const ch = i % 2 === 0 ? "·" : ":";
    if (i === ptr) return <Text color={c}>▼</Text>;
    if (i < lit) return <Text color={c}>{ch}</Text>;
    return <Text dimColor>{ch}</Text>;
  });
};

/** live2d — model unzip; the expand boundary (█░ loose blocks vs ▚▞
 *  compressed checker) sweeps with `vis` and keeps shuttling. */
const unzip = (accent: string): Strip => (frame, vis, done) => {
  if (done === "fail") return failStrip();
  const c = col(done, accent);
  const pos = tri(frame, Math.max(2, Math.round(vis * (W - 1))));
  return row(i => {
    if (i < pos) return i % 2 === 0 ? <Text color={c}>█</Text> : <Text color={c} dimColor>░</Text>;
    return i % 2 === 0 ? <Text color={c} dimColor>▚</Text> : <Text color={c} dimColor>▞</Text>;
  });
};

/** TTS — symmetric equaliser peak ▁▂▃▄▅▆▇█; the peak sways with frame
 *  and the height scales with `vis` (floored so it always moves). */
const peak = (accent: string): Strip => (frame, vis, done) => {
  if (done === "fail") return failStrip();
  const c = col(done, accent);
  const amp = Math.max(0.25, vis);
  const center = W / 2 + Math.sin(frame * 0.3) * (W / 4);
  return row(i => {
    const d = Math.abs(i - center);
    const h = Math.max(0, 1 - d / (W / 2));
    const lvl = clamp(Math.round(h * amp * (BARS.length - 1)), 0, BARS.length - 1);
    return <Text color={c}>{BARS[lvl]}</Text>;
  });
};

// ── small render helpers ──────────────────────────────────────────────
function row(cell: (i: number) => React.ReactElement): React.ReactElement {
  const out: React.ReactElement[] = [];
  for (let i = 0; i < W; i++) out.push(<React.Fragment key={i}>{cell(i)}</React.Fragment>);
  return <Text>{out}</Text>;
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
const DEFAULT_ANIM: PhaseAnim = { accent: "#5fdce0", strip: sweep("#5fdce0") };
const ANIMS: Record<string, PhaseAnim> = {
  filesystem: { accent: "#7dd3fc", strip: sweep("#7dd3fc") },
  memory:     { accent: "#c084fc", strip: glide("#c084fc") },
  knowledge:  { accent: "#86efac", strip: arrowSweep("#86efac") },
  skills:     { accent: "#fde047", strip: dashBuild("#fde047") },
  "MCP tools":{ accent: "#f97316", strip: link("#f97316") },
  agent:      { accent: "#f472b6", strip: nodeGraph("#f472b6") },
  scheduler:  { accent: "#34d399", strip: ticks("#34d399") },
  live2d:     { accent: "#e879f9", strip: unzip("#e879f9") },
  TTS:        { accent: "#fb7185", strip: peak("#fb7185") },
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
  /** Wall-clock ms when the phase started — drives per-phase visual
   *  range so a just-started phase sweeps a short span. */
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
    // A resolved phase (ok/fail) shows its full-range form: ok → green,
    // fail → failStrip. While running, vis widens 0→1 across the floor so
    // a just-started phase sweeps a short span and a long one widens out.
    const vis = done ? 1 : clamp((now - p.started) / PHASE_MIN_VISUAL_MS, 0, 1);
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

// ── Banner — just the Logo, no subline ────────────────────────────────
export function BootBanner(): React.ReactElement {
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Logo />
    </Box>
  );
}
