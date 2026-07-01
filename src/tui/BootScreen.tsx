// Boot animation — Ink React component. The renderer mounts on the
// alt-screen so Windows Terminal / PowerShell ConPTY handles cursor
// positioning natively (bare ANSI cursor-up + clear-EOL trips ConPTY's
// batched-write optimisation and the user sees blank lines on
// `lucky serve`). The parent unmounts this once every phase has
// resolved so the "ready" summary card lands on the main screen buffer.
//
// Visual design follows ui-ux-pro-max's "Lucky Boot Screen" system:
//   - OLED-dark palette (Ink uses terminal defaults)
//   - Monospace, JetBrains Mono on most setups (terminal-native)
//   - Block-level animations: each phase gets a multi-cell animation
//     strip (progress bar, dashed track, connecting bars, node graph)
//     rather than a single spinning character — reads as designed
//     motion, not a generic loader
//   - Reuses <Logo> for the header instead of inlining a wordmark
//   - Completed rows fade to ✓/✗ with the final strip frame preserved
//   - Quantified rows (ollama pull, etc.) render a bar fill in place
//     of the abstract animation
//   - A trailing "logs" section captures stray stdout via the unified
//     captureBootLog channel so the boot screen is the single source
//     of truth for everything happening at boot
import React from "react";
import { Box, Text } from "ink";
import { Logo } from "./components/logo.js";
import { colors } from "./design/tokens.js";

// ── Block animation tracks ────────────────────────────────────────────
// Each animation is a string of equal-width cells. `frame` indexes
// into a sliding window so the moving part shifts across a fixed-width
// track. Frame interval is 80ms (≈12fps) on the renderer side.
//
// Block cells are full-width (`█` = 1 col) so adjacent cells form a
// continuous bar/track — the animation reads as a single shape moving
// across a path, not a per-cell character morphing in place.

interface PhaseAnim { track: string; width: number; accent: string }
const DEFAULT_ANIM: PhaseAnim = { track: "░░░░░░░░░░░░░░░░", width: 16, accent: "#5fdce0" };

const ANIMS: Record<string, PhaseAnim> = {
  // filesystem — full progress bar sweeping left→right, then settles
  filesystem: { track: "▓▓▓▓▒▒▒▒░░░░░░░░░", width: 16, accent: "#7dd3fc" },
  // memory — single dense block gliding across a dim track
  memory:     { track: "██░░░░░░░░░░░░░░", width: 16, accent: "#c084fc" },
  // knowledge — arrow sweep across a wide track
  knowledge:  { track: "─" + "─".repeat(15), width: 16, accent: "#86efac" },
  // skills — dashed build line
  skills:     { track: "─ ─ ─ ─ ─ ─ ─ ─", width: 16, accent: "#fde047" },
  // MCP — connecting bar between client and server tags
  "MCP tools":{ track: "█" + "▒".repeat(8) + "█", width: 10, accent: "#f97316" },
  // agent — graph nodes lighting up one at a time
  agent:      { track: "○─○─○─○─○─○─○─○", width: 15, accent: "#a78bfa" },
  // scheduler — tick marks advancing across a timeline
  scheduler:  { track: "·:·:·:·:·:·:·:·", width: 15, accent: "#34d399" },
  // TTS — equaliser-style block pair
  TTS:        { track: "▁▂▃▄▅▆▇█▇▆▅▄▃▂▁", width: 14, accent: "#fb7185" },
};

/** Shift the visible window of an animation track by `frame` cells.
 *  Cells that fall off the right re-enter on the left, so the motion
 *  reads as a continuous loop on a fixed-width strip. */
function shift(track: string, width: number, frame: number): string {
  if (track.length === 0) return " ".repeat(width);
  // Pad/trim so the base track covers exactly `width` cols
  let base = track.length > width ? track.slice(0, width) : track;
  while (base.length < width) base += " ";
  const cells = [...base];
  const n = cells.length;
  const offset = ((frame % n) + n) % n;
  const out = new Array<string>(n);
  for (let i = 0; i < n; i++) out[i] = cells[(i + offset) % n];
  return out.join("");
}

function animFor(label: string): PhaseAnim {
  if (ANIMS[label]) return ANIMS[label];
  const prefix = Object.keys(ANIMS).find((k) => label.startsWith(k));
  return prefix ? ANIMS[prefix] : DEFAULT_ANIM;
}

function colorFor(label: string, done: { ok: boolean } | undefined): string {
  if (done?.ok) return "#22c55e";
  if (done && !done.ok) return "#ef4444";
  return animFor(label).accent;
}

// ── Progress bar (quantified row) ─────────────────────────────────────
// Used when a sub-row reports a 0..1 ratio (ollama pull, file copy, …).
// 24-bit gradient fill over a dim background, percentage suffix.
function ProgressBar({ ratio }: { ratio: number }): React.ReactElement {
  const width = 20;
  const filled = Math.max(0, Math.min(width, Math.round(ratio * width)));
  const cells: React.ReactElement[] = [];
  for (let i = 0; i < width; i++) {
    if (i < filled) {
      const t = i / Math.max(1, width - 1);
      const h = Math.round(180 - 40 * t);
      cells.push(<Text key={i} color={hueHex(h, 0.7, 0.6)}>{"█"}</Text>);
    } else {
      cells.push(<Text key={i} dimColor>{"░"}</Text>);
    }
  }
  return <Text>{cells} {Math.round(ratio * 100)}%</Text>;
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

// ── Animation strip ───────────────────────────────────────────────────
// Renders one phase's moving block strip. While running, `frame`
// drives the shift; once done, freezes on the strip's "settled" state
// (full bar for ok, dimmed bar for fail).
function AnimStrip({ anim, frame, done }: { anim: PhaseAnim; frame: number; done?: { ok: boolean; ms: number } }): React.ReactElement {
  if (done?.ok) {
    // Settled: full bar in the success color
    return <Text color="#22c55e">{"█".repeat(anim.width)}</Text>;
  }
  if (done && !done.ok) {
    // Failed: full dim bar
    return <Text dimColor>{"█".repeat(anim.width)}</Text>;
  }
  return <Text color={anim.accent}>{shift(anim.track, anim.width, frame)}</Text>;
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
  /** ms-since-epoch captured when the line arrived — used so the
   *  boot screen can render them in arrival order across frames. */
  t: number;
  /** Source tag, dim prefix: "live2d", "cron", "skill", etc. */
  tag?: string;
  text: string;
}

export interface BootScreenProps {
  phases: Map<symbol, BootPhase>;
  frame: number;
  /** Last few stray stdout lines captured by the log channel. Shown
   *  as a dim "logs" section beneath the phases so the boot screen
   *  is the single source of truth for everything happening at boot. */
  logs?: BootLogLine[];
}

export function BootScreen({ phases, frame, logs = [] }: BootScreenProps): React.ReactElement {
  const rows: React.ReactElement[] = [];
  for (const [, p] of phases) {
    const anim = animFor(p.label);
    const accent = colorFor(p.label, p.done);
    const suffix = p.done
      ? p.done.summary ?? (p.done.ms >= 200 ? `${p.done.ms}ms` : undefined)
      : p.detail;
    rows.push(
      <Box key={`p:${p.label}`} flexDirection="column">
        <Box>
          <Text bold color={accent}>{p.label.padEnd(14)}</Text>
          <Text>{"  "}</Text>
          <AnimStrip anim={anim} frame={frame} done={p.done} />
          {suffix ? <Text dimColor>{"  " + suffix}</Text> : null}
        </Box>
        {p.subs.size > 0 ? (
          <Box flexDirection="column" marginLeft={2}>
            {[...p.subs.values()].map((s) => {
              const sAnim = animFor(p.label);
              const sAccent = s.state === "ok" ? "#22c55e" : s.state === "fail" ? "#ef4444" : sAnim.accent;
              return (
                <Box key={`s:${p.label}/${s.label}`}>
                  <Text color={sAccent}>{s.state === "run" ? shift(sAnim.track, sAnim.width, frame) : "█".repeat(sAnim.width)}</Text>
                  <Text>{"  " + s.label}</Text>
                  {s.state === "run" && s.ratio !== undefined
                    ? <Text>{"  "}<ProgressBar ratio={s.ratio} /></Text>
                    : s.detail ? <Text dimColor>{"  " + s.detail}</Text> : null}
                </Box>
              );
            })}
          </Box>
        ) : null}
      </Box>,
    );
  }
  // Trailing log section — only render if there are stray lines.
  // Capped by the unified channel; this just renders whatever's there.
  if (logs.length > 0) {
    rows.push(<Box key="logs:spacer" height={1} />);
    rows.push(
      <Box key="logs:head">
        <Text dimColor>{"  ── log ──"}</Text>
      </Box>,
    );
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

// ── Banner ────────────────────────────────────────────────────────────
// Reuses the project-wide <Logo> for the wordmark — single source of
// truth, consistent with the TUI shell. The "starting up" subline sits
// beneath it so the boot screen reads as a labelled header + status
// stack, not a re-built mini-screen.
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