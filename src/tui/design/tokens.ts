import type { AgentPhase } from "@/agents/state.js";

// ── Color card ──
// Role-mapped palette: each color owns one semantic job (no scattered accents).
// undefined means "use dim / default terminal color" at the call site.

export const colors = {
  // foreground hierarchy
  bright: "whiteBright", // primary text
  muted: "blackBright", // lowest-rank hints

  // brand (LUCKY) — chrome: prompt caret, logo, links/suggestions, "LUCKY" loader
  brand: "cyan",
  brandHi: "cyanBright",

  // semantic
  ok: "green",
  warn: "yellow",
  err: "red",
  info: "blue",

  // context accents — distinct, one job each
  assistant: "green", // persona identity line
  tool: "yellow", // tool name + running spinner
  thinking: "magenta", // reasoning

  // surfaces
  pasteBg: "blackBright", // user bubble background
  diff: { add: "#326135", del: "#782e36", text: "whiteBright" },
  risk: { low: "green", medium: "yellow", high: "red" },
} as const;

// ── Spacing tokens ──

export const spacing = {
  messageIndent: 2,
  resultIndent: 2,
  sectionGap: 1,
};

// ── Border styles ──

export const border = {
  statusBar: "round",
  input: "single",
  logo: "round",
} as const;

// ── Size constants ──

export const sizes = {
  messageWindow: 10,
  foldMax: 20,
  multilineMaxHeight: 15,
  pasteThreshold: 200,
};

// ── Animation timing ──

/** Live-cursor blink period (ms). Terminal-appropriate cadence. */
export const caretBlinkMs = 530;

// ── Glyph vocabulary ──
// Single source for the Unicode marks used across the TUI so no component
// hardcodes a character (consistency + no emoji as icons).

export const glyphs = {
  bullet: "⏺", // action / running marker
  ok: "✓",
  err: "✗",
  branch: "⎿", // tree connector under a tool / nested result
  thinking: "✻", // reasoning block
  select: "▶", // menu / option selection marker
  prompt: "❯", // input caret
  caret: "▋", // streaming-text block cursor
} as const;

// ── Role markers ──
// Claude-Code-style: role is conveyed by a glyph, never a word label.
// Assistant is label-free (no entry) — its content flows directly.
export const roles = {
  user: { glyph: glyphs.bullet, color: colors.muted },
} as const;

// ── Spinner types ──
// Curated cli-spinners frame sets (rendered via ink-spinner). One type per
// context so each animation phase reads distinctly; "dots" is the Claude Code
// classic braille, "aesthetic" gives the thinking phase its own feel.

export type SpinnerType = "dots" | "aesthetic" | "arc" | "moon" | "layer" | "line";
export type SpinnerContext = "loader" | "tool" | "thinking";

export const spinnerTypes: Record<SpinnerContext, SpinnerType> = {
  loader: "dots",
  tool: "dots",
  thinking: "aesthetic",
};

// ── Phase display ──
// Maps the agent's coarse graph phase to the bottom status line. `done`
// hides the loader entirely. Fine-grained per-thought / per-tool state
// stays inline (ThinkingBlock / ToolCallCard) — this is only the coarse
// "what is the agent doing" line.
export const phases: Record<
  AgentPhase,
  { label: string; spinner: SpinnerContext; color: string; hide?: true }
> = {
  init: { label: "Thinking", spinner: "thinking", color: colors.thinking },
  routing: { label: "Thinking", spinner: "loader", color: colors.brand },
  executing: { label: "Working", spinner: "tool", color: colors.tool },
  reviewing: { label: "Reviewing", spinner: "loader", color: colors.brand },
  done: { label: "", spinner: "loader", color: colors.brand, hide: true },
};
