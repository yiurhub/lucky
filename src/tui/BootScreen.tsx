// Boot animation — Ink React component. Renders the multi-phase
// spinner trail in an alt-screen so Windows Terminal / PowerShell
// ConPTY handles the cursor positioning natively (the bare-ANSI
// version tripped ConPTY's batched-write optimisation and the user
// saw blank lines on `lucky serve`). After the last phase settles
// the parent unmounts this component and prints the "ready" summary
// card on the main screen.
//
// Visual design follows ui-ux-pro-max's "Lucky Boot Screen" system:
//   - OLED-dark palette (#0F172A base, #22C55E success accent)
//   - JetBrains Mono (terminal default monospace — automatic)
//   - Progressive disclosure: only the most relevant per-row info
//   - Per-phase unique animation (filesystem pulse, memory braille
//     fill, knowledge scan arrow, skills block build, MCP signal
//     wave, agent graph, scheduler arrow cycle) — the variety
//     reads as a designed system, not a single spinner
//   - Completed rows fade to ✓/✗ with a dim elapsed-time suffix
//   - Quantified rows (ollama pull, etc.) render a cyan→green
//     progress bar in place of the dim text suffix
//   - A trailing "logs" section captures stray console.log output
//     (Live2D, Cron file-watch) so the boot screen is the single
//     source of truth for everything happening at boot
import React from "react";
import { Box, Text } from "ink";

// ── Per-phase animation registry ─────────────────────────────────────
// Each phase is identified by a label substring. Match → unique
// glyph sequence + accent color. Unknown phases fall through to the
// default quarter-circle spinner so the system degrades gracefully.
// Frame interval: 80ms (≈12fps) — slow enough to read, fast enough
// to feel alive. Each variant picks a glyph class whose motion
// vector is different (vertical, radial, lateral) so concurrent
// phases don't all read as "the same spinner".

interface PhaseAnim { frames: string[]; accent: string }
const DEFAULT_ANIM: PhaseAnim = { frames: ["◐", "◓", "◑", "◒"], accent: "#5fdce0" };

const ANIMS: Record<string, PhaseAnim> = {
  // vertical bar pulse — fast sweep, fills and drains
  filesystem: { frames: ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█", "▇", "▆", "▅", "▄", "▃", "▂"], accent: "#7dd3fc" },
  // braille dot fill — solid form that emerges from sparse pattern
  memory:     { frames: ["⠁", "⠃", "⠇", "⡇", "⡏", "⡟", "⡿", "⣿", "⣿", "⡿", "⡟", "⡏", "⡇", "⠇", "⠃"], accent: "#c084fc" },
  // lateral scan — five-cursor block sweeping right, resets each cycle
  knowledge:  { frames: ["▹▹▹▹▹", "▹▹▹▹▹", "▹▹▹▹▹", "▹▹▹▹▹"], accent: "#86efac" },
  // block build — thin to full, repeating
  skills:     { frames: ["▏", "▎", "▍", "▌", "▋", "▊", "▉", "█", "▉", "▊", "▋", "▌", "▍", "▎"], accent: "#fde047" },
  // signal wave — same cells as filesystem, paired with a slower
  // cadence on the boot-renderer side so concurrent phases differ
  "MCP tools":{ frames: ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█", "▇", "▆", "▅", "▄", "▃", "▂"], accent: "#f97316" },
  // radial — figure-eight through compass directions
  agent:      { frames: ["◌", "◜", "◠", "◝", "◞", "◟", "◡", "◞"], accent: "#a78bfa" },
  // alternating rotation arrows
  scheduler:  { frames: ["↺", "↻", "↺", "↻"], accent: "#34d399" },
  // paired eighth-note pulse
  TTS:        { frames: ["♪", "♫", "♪", "♫"], accent: "#fb7185" },
};

function animFor(label: string): PhaseAnim {
  // Exact match first, then prefix match (e.g. "MCP tools" matches
  // "MCP tools" exactly AND a phase named "MCP tools/foo" via prefix).
  if (ANIMS[label]) return ANIMS[label];
  const prefix = Object.keys(ANIMS).find((k) => label.startsWith(k));
  return prefix ? ANIMS[prefix] : DEFAULT_ANIM;
}

function AnimGlyph({ anim, frame }: { anim: PhaseAnim; frame: number }): React.ReactElement {
  const ch = anim.frames[frame % anim.frames.length];
  return <Text color={anim.accent}>{ch}</Text>;
}

// ── Progress bar ──────────────────────────────────────────────────────
function ProgressBar({ ratio }: { ratio: number }): React.ReactElement {
  const width = 16;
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
    const isRunning = !p.done;
    const glyph = p.done
      ? (p.done.ok ? <Text color="green">{"✓"}</Text> : <Text color="red">{"✗"}</Text>)
      : <AnimGlyph anim={anim} frame={frame} />;
    const suffix = p.done
      ? p.done.summary ?? (p.done.ms >= 200 ? `${p.done.ms}ms` : undefined)
      : p.detail;
    rows.push(
      <Box key={`p:${p.label}`}>
        <Text bold color="cyan">{"lucky "}</Text>
        {glyph}
        <Text>{" " + p.label}</Text>
        {suffix ? <Text dimColor>{"  " + suffix}</Text> : null}
      </Box>,
    );
    for (const [, s] of p.subs) {
      const sGlyph = s.state === "run"
        ? <AnimGlyph anim={anim} frame={frame} />
        : s.state === "ok" ? <Text color="green">{"✓"}</Text> : <Text color="red">{"✗"}</Text>;
      rows.push(
        <Box key={`s:${p.label}/${s.label}`} marginLeft={2}>
          <Text>{"  "}</Text>
          {sGlyph}
          <Text>{" " + s.label}</Text>
          {s.state === "run" && s.ratio !== undefined
            ? <Text>{"  "}<ProgressBar ratio={s.ratio} /></Text>
            : s.detail ? <Text dimColor>{"  " + s.detail}</Text> : null}
        </Box>,
      );
    }
  }
  // Trailing log section — only render if there are stray lines.
  // Two-line max so the boot screen doesn't scroll on chatty
  // subsystems (Live2D, Cron file-watch). The unified channel in
  // the boot-renderer caps the buffer.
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
const BANNER_RAMP = ["#52e0e0", "#7bc4e2", "#a3a7e3", "#cb8be4", "#dd82d4"];

function GradientWord({ word }: { word: string }): React.ReactElement {
  const chars = [...word];
  return (
    <Text>
      {chars.map((ch, i) => {
        const color = BANNER_RAMP[Math.min(BANNER_RAMP.length - 1, Math.floor((i / Math.max(1, chars.length - 1)) * (BANNER_RAMP.length - 1)))];
        return <Text key={i} color={color}>{ch}</Text>;
      })}
    </Text>
  );
}

export function BootBanner({ subline = "starting up" }: { subline?: string }): React.ReactElement {
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text color="cyan">{"╭──────────────────────────────╮"}</Text>
      <Box>
        <Text color="cyan">{"│   "}</Text>
        <GradientWord word=" lucky " />
        <Text dimColor>{" " + (subline + " ".repeat(13)).slice(0, 13) + " "}</Text>
        <Text color="cyan">{"│"}</Text>
      </Box>
      <Text color="cyan">{"╰──────────────────────────────╯"}</Text>
    </Box>
  );
}
