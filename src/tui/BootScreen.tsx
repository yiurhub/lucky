// Boot animation — Ink React component. The renderer mounts on the
// alt-screen so Windows Terminal / PowerShell ConPTY handles cursor
// positioning natively (bare ANSI cursor-up + clear-EOL trips ConPTY's
// batched-write optimisation and the user sees blank lines on
// `lucky serve`). The parent unmounts this once every phase has
// resolved so the "ready" summary card lands on the main screen buffer.
//
// Each phase gets a structurally DIFFERENT animation (not the same
// shift-the-string trick with different characters): a cumulative
// fill bar, an audio equaliser, a scan beam with a trailing tail,
// a block-by-block build, a client→server connect handshake, a node
// graph lighting up in sequence, a timeline pointer advancing. The
// variety reads as a designed system, not a single generic loader.
//
// Reuses <Logo> for the header (single source of truth, consistent
// with the TUI shell) and design tokens for the border color.
import React from "react";
import { Box, Text } from "ink";
import { Logo } from "./components/logo.js";
import { colors } from "./design/tokens.js";

// ── Animation primitives ──────────────────────────────────────────────
// Each returns a fixed-width strip (all the same width so the column
// of phases lines up). `frame` is the renderer's monotonic tick
// (≈12fps); motion is fully derived from it so there is no randomness
// and consecutive renders are stable. `done` freezes the strip on its
// completion state. Every primitive is a pure function of (frame, done).

const W = 18; // track width — shared so phases align vertically
const OK = "#22c55e";
const FAIL = "#ef4444";
// block-height ramp for the equaliser (low→high)
const BARS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];

type Done = "ok" | "fail" | undefined;
type Strip = (frame: number, done: Done) => React.ReactElement;

/** Cumulative fill bar — charges 0→full→0 on a triangle wave.
 *  Reads as a progress bar cycling, the classic "warming up" shape. */
const fillBar = (accent: string): Strip => (frame, done) => {
  if (done === "ok") return solid(OK);
  if (done === "fail") return solid(FAIL, true);
  const period = 2 * W;
  const t = (frame % period) / period; // 0..1
  const ratio = t < 0.5 ? t * 2 : (1 - t) * 2; // triangle 0→1→0
  const filled = Math.round(ratio * (W - 1));
  return row(i => i < filled ? <Text color={accent}>█</Text> : <Text dimColor>░</Text>);
};

/** Audio equaliser — N bars whose heights bob on independent sine
 *  phases. Reads as a live signal, distinct from a linear fill. */
const equaliser = (accent: string, n = 7): Strip => (frame, done) => {
  if (done === "ok") return solid(OK);
  if (done === "fail") return solid(FAIL, true);
  return row(i => {
    if (i >= n) return <Text> </Text>;
    const h = (Math.sin(frame * 0.35 + i * 1.1) + 1) / 2; // 0..1
    const lvl = Math.max(0, Math.min(BARS.length - 1, Math.round(h * (BARS.length - 1))));
    return <Text color={accent}>{BARS[lvl]}</Text>;
  });
};

/** Scan beam — a bright head sweeps left→right leaving a short fading
 *  tail, over a dim dotted track. Reads as a scanner / seek. */
const scanBeam = (accent: string): Strip => (frame, done) => {
  if (done === "ok") return solid(OK);
  if (done === "fail") return solid(FAIL, true);
  const pos = frame % W;
  return row(i => {
    const d = pos - i;
    if (d === 0) return <Text color={accent}>█</Text>;
    if (d > 0 && d <= 4) return <Text color={accent}>▒</Text>;
    return <Text dimColor>·</Text>;
  });
};

/** Block-by-block build — discrete tiles flip from empty □ to filled ■
 *  one at a time; once all are lit they hold, then the cycle resets.
 *  Reads as assembling/installing in chunks. */
const blockBuild = (accent: string, n = 9): Strip => (frame, done) => {
  if (done === "ok") return solid(OK);
  if (done === "fail") return solid(FAIL, true);
  const lit = frame % (n + 4); // +4 hold frames at full
  return row(i => i < n
    ? (i < lit ? <Text color={accent}>■</Text> : <Text dimColor>□</Text>)
    : <Text> </Text>);
};

/** Connect handshake — fixed `cli` and `srv` endpoints with a link
 *  between them; a pulse travels cli→srv, and on arrival the whole
 *  link goes solid (connection established). */
const connect = (accent: string): Strip => (frame, done) => {
  const link = W - 8; // leave room for "cli " + " " + "srv"
  const arrived = done === "ok" || (frame % (link + 4)) >= link;
  const pos = (frame % (link + 4));
  const cells: React.ReactElement[] = [];
  cells.push(<Text key="cli" bold color={arrived ? OK : accent}>cli</Text>);
  cells.push(<Text key="s1"> </Text>);
  for (let i = 0; i < link; i++) {
    if (arrived) cells.push(<Text key={"l" + i} color={OK}>━</Text>);
    else if (i === pos) cells.push(<Text key={"l" + i} color={accent}>●</Text>);
    else if (i < pos) cells.push(<Text key={"l" + i} dimColor>─</Text>);
    else cells.push(<Text key={"l" + i} dimColor>·</Text>);
  }
  cells.push(<Text key="s2"> </Text>);
  cells.push(<Text key="srv" bold color={arrived ? OK : undefined}>srv</Text>);
  return <Text>{cells}</Text>;
};

/** Node graph — a row of nodes light up ● in sequence left→right over
 *  dim links, then reset. Reads as neurons/units coming online. */
const nodeGraph = (accent: string, n = 7): Strip => (frame, done) => {
  if (done === "ok") return solid(OK);
  if (done === "fail") return solid(FAIL, true);
  const lit = frame % (n + 3);
  const cells: React.ReactElement[] = [];
  for (let i = 0; i < n; i++) {
    cells.push(i < lit ? <Text key={"n" + i} color={accent}>●</Text> : <Text key={"n" + i} dimColor>○</Text>);
    if (i < n - 1) cells.push(<Text key={"e" + i} dimColor>─</Text>);
  }
  return <Text>{cells}</Text>;
};

/** Timeline pointer — a ▼ marker advances over a dotted axis, turning
 *  each tick it passes into a solid ▪. Reads as a schedule arming. */
const timeline = (accent: string, n = 9): Strip => (frame, done) => {
  if (done === "ok") return solid(OK);
  if (done === "fail") return solid(FAIL, true);
  const pos = frame % (n + 2);
  return row(i => {
    if (i >= n) return <Text> </Text>;
    if (i === pos) return <Text color={accent}>▼</Text>;
    if (i < pos) return <Text color={accent}>▪</Text>;
    return <Text dimColor>·</Text>;
  });
};

/** Wave + bouncing note — a dim waveform with a bright ♪ hopping
 *  along it. Used for the audio (TTS) phase. */
const wave = (accent: string): Strip => (frame, done) => {
  if (done === "ok") return solid(OK);
  if (done === "fail") return solid(FAIL, true);
  const pos = frame % W;
  return row(i => i === pos ? <Text color={accent}>♪</Text> : <Text dimColor>~</Text>);
};

// ── small render helpers ──────────────────────────────────────────────
function row(cell: (i: number) => React.ReactElement): React.ReactElement {
  const out: React.ReactElement[] = [];
  for (let i = 0; i < W; i++) out.push(<React.Fragment key={i}>{cell(i)}</React.Fragment>);
  return <Text>{out}</Text>;
}
function solid(color: string, dim = false): React.ReactElement {
  return <Text color={color} dimColor={dim}>{"█".repeat(W)}</Text>;
}

// ── Per-phase registry ────────────────────────────────────────────────
// Label → (accent, animation). Unknown labels fall through to the
// fill bar so the system degrades gracefully. Prefix match lets a
// phase named "MCP tools/foo" inherit "MCP tools"'s handshake.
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

// ── Quantified progress bar (sub-row with a 0..1 ratio) ───────────────
function ProgressBar({ ratio }: { ratio: number }): React.ReactElement {
  const filled = Math.max(0, Math.min(W, Math.round(ratio * W)));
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
  const rows: React.ReactElement[] = [];
  for (const [, p] of phases) {
    const anim = animFor(p.label);
    const done: Done = p.done ? (p.done.ok ? "ok" : "fail") : undefined;
    const suffix = p.done
      ? p.done.summary ?? (p.done.ms >= 200 ? `${p.done.ms}ms` : undefined)
      : p.detail;
    rows.push(
      <Box key={`p:${p.label}`} flexDirection="column">
        <Box>
          <Text bold color={done === "fail" ? FAIL : anim.accent}>{p.label.padEnd(13)}</Text>
          <Text>{"  "}</Text>
          {anim.strip(frame, done)}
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
                    : anim.strip(frame, sDone)}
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
