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
//   - Spinner colour slides through cyan→magenta over each tick
//   - Completed rows fade to ✓/✗ with a dim elapsed-time suffix
//   - Quantified rows (ollama pull, etc.) render a cyan→green
//     progress bar in place of the dim text suffix
import React from "react";
import { Box, Text } from "ink";
import { colors, spacing } from "./design/tokens.js";

const FRAMES = ["◐", "◓", "◑", "◒"];

// Hue ramp for the spinner glyph — each character is a separate
// <Text> so the colour slides across the frame. Two frames are
// pre-baked; frame index selects the offset so the gradient appears
// to scroll every tick.
const SPINNER_RAMP = ["#5fdce0", "#7ec3e2", "#9da9e3", "#bd8fe4", "#dd75e5", "#e082d4"];

function SpinnerGlyph({ frame }: { frame: number }): React.ReactElement {
  const ch = FRAMES[frame % FRAMES.length];
  const color = SPINNER_RAMP[frame % SPINNER_RAMP.length];
  return <Text color={color}>{ch}</Text>;
}

function ProgressBar({ ratio }: { ratio: number }): React.ReactElement {
  const width = 16;
  const filled = Math.max(0, Math.min(width, Math.round(ratio * width)));
  // Cyan→green hex ramp shared with the boot banner for visual
  // continuity with the headline.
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
  return (
    <Text>
      {cells} {Math.round(ratio * 100)}%
    </Text>
  );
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

export interface BootScreenProps {
  phases: Map<symbol, BootPhase>;
  /** Spinner frame index, driven by the parent's setInterval. */
  frame: number;
}

export function BootScreen({ phases, frame }: BootScreenProps): React.ReactElement {
  const rows: React.ReactElement[] = [];
  for (const [, p] of phases) {
    const isRunning = !p.done;
    const glyph = p.done
      ? (p.done.ok ? <Text color="green">{"✓"}</Text> : <Text color="red">{"✗"}</Text>)
      : <SpinnerGlyph frame={frame} />;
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
        ? <SpinnerGlyph frame={frame} />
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
  return <Box flexDirection="column">{rows}</Box>;
}

const BANNER_RAMP = ["#52e0e0", "#7bc4e2", "#a3a7e3", "#cb8be4", "#dd82d4"];

function GradientWord({ word }: { word: string }): React.ReactElement {
  // Render each character with its own <Text colour> so the
  // wordmark visually gradients through the spectrum. The banner
  // is short (5–7 chars) so this is fine as one cell per char.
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
  // Box is 30 cols wide; pad the subline so the right border aligns
  // regardless of the subline length. Rounded corners from
  // "lucky" mood: light cyan rounded box.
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
