import React, { type FC, useState } from "react";
import { Box, Text } from "ink";
import {
  SPINNER_FRAMES,
  SPINNER_FRAME_MS,
  SPINNER_CLOCK_MS,
  SHOW_TOKENS_AFTER_MS,
  SPINNER_VERBS,
  colors,
  phases,
  type SpinnerContext,
} from "../../design/tokens.js";
import type { AgentPhase } from "@/agents/state.js";
import {
  parseRGB,
  toRGBColor,
  interpolateColor,
  useAnimationFrame,
  stalledIntensity,
  formatDuration,
  formatNumber,
} from "./spinner-utils.js";
import { spinnerActivity } from "../../stores/spinner-activity.js";

/** CC SpinnerGlyph: `[...frames, ...reverse]` ping-pong. Index 0..5 then 5..0
 *  gives the breathing motion; Math.floor(time/120) advances one frame. */
const FULL_FRAMES = [...SPINNER_FRAMES, ...[...SPINNER_FRAMES].reverse()];
const frameAt = (time: number): number =>
  Math.floor(time / SPINNER_FRAME_MS) % FULL_FRAMES.length;

const STALLED_RED = parseRGB(colors.stalledRed)!;
const REDUCED_MOTION_DOT = "●";

/** The animated glyph. `color` is the accent (a CC theme key resolved to rgb);
 *  `stalled` 0..1 interpolates it toward stalledRed (CC SpinnerGlyph). Reduced
 *  motion collapses to a single `●` on a 2s visible/dim cycle. Fixed width=2
 *  so the message beside it never shifts column as the glyph changes. */
export const SpinnerGlyph: FC<{
  frame: number;
  color: string;
  stalled?: number;
  reducedMotion?: boolean;
  time?: number;
}> = ({ frame, color, stalled = 0, reducedMotion = false, time = 0 }) => {
  if (reducedMotion) {
    const dim = Math.floor(time / 1000) % 2 === 1;
    return (
      <Box width={2}>
        <Text color={color} dimColor={dim}>{REDUCED_MOTION_DOT}</Text>
      </Box>
    );
  }
  const ch = FULL_FRAMES[frame % FULL_FRAMES.length];
  if (stalled > 0) {
    const base = parseRGB(color);
    if (base) {
      const c = interpolateColor(base, STALLED_RED, stalled);
      return <Box width={2}><Text color={toRGBColor(c)}>{ch}</Text></Box>;
    }
  }
  return <Box width={2}><Text color={color}>{ch}</Text></Box>;
};

/** CC GlimmerMessage: a 3-column shimmer window (±1 col of `glimmerIndex`) sweeps
 *  across the verb. Outside the window the text is the base accent; inside it
 *  the shimmer color. tool-use mode flashes the whole message at once instead.
 *  Stalled text interpolates toward red like the glyph. Verbs are ASCII so a
 *  char-index split matches CC's column split. A trailing space pads the glyph
 *  gap. */
const GlimmerMessage: FC<{
  message: string;
  mode: SpinnerMode;
  messageColor: string;
  shimmerColor: string;
  glimmerIndex: number;
  flashOpacity: number;
  stalled: number;
}> = ({ message, mode, messageColor, shimmerColor, glimmerIndex, flashOpacity, stalled }) => {
  if (!message) return null;
  if (stalled > 0) {
    const base = parseRGB(messageColor);
    const c = base ? toRGBColor(interpolateColor(base, STALLED_RED, stalled)) : messageColor;
    return <><Text color={c}>{message}</Text><Text color={c}> </Text></>;
  }
  if (mode === "tool-use") {
    const base = parseRGB(messageColor);
    const sh = parseRGB(shimmerColor);
    const c = base && sh ? toRGBColor(interpolateColor(base, sh, flashOpacity))
      : flashOpacity > 0.5 ? shimmerColor : messageColor;
    return <><Text color={c}>{message}</Text><Text color={messageColor}> </Text></>;
  }
  const start = glimmerIndex - 1;
  const end = glimmerIndex + 1;
  if (start >= message.length || end < 0) {
    return <><Text color={messageColor}>{message}</Text><Text color={messageColor}> </Text></>;
  }
  const clamped = Math.max(0, start);
  const before = message.slice(0, clamped);
  const shim = message.slice(clamped, end + 1);
  const after = message.slice(end + 1);
  return <>
    {before ? <Text color={messageColor}>{before}</Text> : null}
    <Text color={shimmerColor}>{shim}</Text>
    {after ? <Text color={messageColor}>{after}</Text> : null}
    <Text color={messageColor}> </Text>
  </>;
};

/** CC SpinnerMode — drives glimmer direction/speed and the tool-use flash.
 *  requesting: shimmer sweeps L→R at 50ms; thinking/responding: R→L at 200ms;
 *  tool-use: whole-message sine flash. */
type SpinnerMode = "requesting" | "thinking" | "responding" | "tool-use";

const PHASE_MODE: Record<Exclude<AgentPhase, "done">, SpinnerMode> = {
  init: "thinking",
  routing: "requesting",
  executing: "tool-use",
  reviewing: "thinking",
  compacting: "requesting",
};

/** CC SpinnerAnimationRow: glyph + glimmer verb + parenthesised status suffix
 *  (elapsed · ↓N tokens). Owns the 50ms clock; derives frame, glimmer index,
 *  stall intensity, live token proxy, and elapsed from `time` + the mutable
 *  spinnerActivity probe the adapter writes per chunk. */
export const SpinnerRow: FC<{ phase: AgentPhase; verbose?: boolean }> = ({ phase, verbose = false }) => {
  const reducedMotion = false; // terminal has no reduced-motion pref; hook kept for parity
  const time = useAnimationFrame(reducedMotion ? null : SPINNER_CLOCK_MS);
  const def = phases[phase];
  const mode = phase === "done" ? "thinking" : PHASE_MODE[phase as Exclude<AgentPhase, "done">];

  // Verb: mount-random offset + slow rotation so consecutive turns differ but
  // the word stays stable long enough to read (CC rotates on a timer too). CC
  // appends a trailing ellipsis to the verb (Spinner.tsx:171
  // `effectiveVerb + '…'`).
  const [offset] = useState(() => Math.floor(Math.random() * SPINNER_VERBS.length));
  const message = phase === "compacting"
    ? def.label
    : SPINNER_VERBS[(offset + Math.floor(time / 8000)) % SPINNER_VERBS.length] + "…";

  // Glimmer position/speed (CC SpinnerAnimationRow).
  const glimmerSpeed = mode === "requesting" ? SPINNER_CLOCK_MS : 200;
  const cycleLength = message.length + 20;
  const cyclePosition = Math.floor(time / glimmerSpeed);
  const glimmerIndex = reducedMotion
    ? -100
    : mode === "requesting"
      ? (cyclePosition % cycleLength) - 10
      : message.length + 10 - (cyclePosition % cycleLength);
  const flashOpacity = reducedMotion ? 0 : mode === "tool-use" ? (Math.sin(time / 1000 * Math.PI) + 1) / 2 : 0;

  // Stall + live tokens from the adapter's activity probe.
  const now = Date.now();
  const hasToolActivity = mode === "tool-use";
  const stalled = stalledIntensity(spinnerActivity.lastActivityAt, now, hasToolActivity);
  const tokens = Math.round(spinnerActivity.responseChars / 4);

  // Elapsed since this row mounted ≈ turn elapsed (LoadingPrimitive gates the
  // row to a running thread, so mount == turn start).
  const showTimerAndTokens = verbose || time > SHOW_TOKENS_AFTER_MS;
  const parts: React.ReactNode[] = [];
  if (showTimerAndTokens) parts.push(<Text dimColor key="t">{formatDuration(time)}</Text>);
  if (showTimerAndTokens && tokens > 0) {
    parts.push(<Text dimColor key="sep1"> · </Text>);
    parts.push(<Text dimColor key="tk">↓ {formatNumber(tokens)} tokens</Text>);
  }
  // CC SpinnerAnimationRow's trailing `thinking` slot — the `· thinking` part
  // of the canonical `(elapsed · ↓ tokens · thinking)` status line. Shown
  // while the spinner is in a thinking-phase mode; shimmer-coloured like CC's
  // ThinkingShimmerText. Leading separator only when other parts precede it.
  if (mode === "thinking") {
    if (parts.length) parts.push(<Text dimColor key="sep2"> · </Text>);
    parts.push(<Text key="th" color={colors.thinkingShimmer}>thinking</Text>);
  }
  const status = parts.length ? (
    <>
      <Text dimColor> (</Text>
      {parts}
      <Text dimColor>)</Text>
    </>
  ) : null;

  return (
    <Box flexDirection="row" flexWrap="wrap" marginTop={1} width="100%">
      <SpinnerGlyph frame={frameAt(time)} color={def.color} stalled={stalled} reducedMotion={reducedMotion} time={time} />
      <GlimmerMessage
        message={message}
        mode={mode}
        messageColor={def.color}
        shimmerColor={def.shimmer}
        glimmerIndex={glimmerIndex}
        flashOpacity={flashOpacity}
        stalled={stalled}
      />
      {status}
    </Box>
  );
};

/** Per-context default colour so call sites usually only pass `context`. */
const DEFAULT_COLOR: Record<SpinnerContext, string> = {
  loader: colors.brand,
  tool: colors.tool,
  thinking: colors.thinking,
};

/** Standalone spinning glyph for spots that just want a mark (boot screen,
 *  thinking block, status glyph). Self-clocked; honours the CC frame set and
 *  ping-pong. Kept as the `Spinner` export so existing call sites are
 *  unchanged while the internals drop cli-spinners for the CC hand-rolled
 *  frames. */
export const Spinner: FC<{
  context?: SpinnerContext;
  color?: string;
  intervalMs?: number;
}> = ({ context = "tool", color, intervalMs = SPINNER_FRAME_MS }) => {
  const time = useAnimationFrame(intervalMs);
  return <SpinnerGlyph frame={frameAt(time)} color={color ?? DEFAULT_COLOR[context]} />;
};
