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
} from "@/tui/design/tokens.js";
import type { AgentPhase } from "@/agents/core/state.js";
import { useAnimationFrame } from "@/tui/hooks/use-animation-frame.js";
import {
  parseRGB,
  toRGBColor,
  interpolateColor,
  formatDuration,
  formatNumber,
} from "./spinner-utils.js";
import { spinnerActivity } from "@/tui/stores/spinner-activity.js";
import { getStoredEffort } from "@/tui/stores/effort-store.js";
import { getEffortSuffix } from "@/agents/runtime/effort.js";
import { Byline } from "./Byline.js";
import { figures } from "./figures.js";
import { stringWidth } from "./stringWidth.js";
import { useStalledAnimation } from "./useStalledAnimation.js";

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
 *  tool-use: whole-message sine flash. `tool-input` is a CC sub-mode for
 *  pending tool argument collection (SpinnerModeGlyph renders ↓ for it). */
type SpinnerMode = "requesting" | "thinking" | "responding" | "tool-use" | "tool-input";

const PHASE_MODE: Record<Exclude<AgentPhase, "done">, SpinnerMode> = {
  init: "thinking",
  routing: "requesting",
  executing: "tool-use",
  reviewing: "thinking",
  compacting: "requesting",
};

/** CC `SpinnerModeGlyph` verbatim. Mode-specific leading character:
 *  - requesting → `figures.arrowUp` (↑) — the model is asking for the next token
 *  - thinking / responding / tool-use / tool-input → `figures.arrowDown` (↓)
 *  Returned in a width=2 Box so the message bubble beside it never shifts
 *  column as the glyph changes. */
const SpinnerModeGlyph: FC<{ mode: SpinnerMode }> = ({ mode }) => {
  switch (mode) {
    case "tool-input":
    case "tool-use":
    case "responding":
    case "thinking":
      return <Box width={2}><Text dimColor>{figures.arrowDown}</Text></Box>;
    case "requesting":
      return <Box width={2}><Text dimColor>{figures.arrowUp}</Text></Box>;
  }
};

/** CC SpinnerAnimationRow: glyph + glimmer verb + parenthesised status suffix
 *  (elapsed · ↓N tokens). Owns the 50ms clock; derives frame, glimmer index,
 *  stall intensity, live token proxy, and elapsed from `time` + the mutable
 *  spinnerActivity probe the adapter writes per chunk. For the
 *  `compacting` phase the verb is replaced with a parallelogram progress bar + percentage. */
export const SpinnerRow: FC<{ phase: AgentPhase; verbose?: boolean; compactionProgress?: number; columns?: number }> = ({ phase, verbose = false, compactionProgress = 0, columns = 80 }) => {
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
    ? def.label + "…"
    : SPINNER_VERBS[(offset + Math.floor(time / 8000)) % SPINNER_VERBS.length] + "…";

  // CC `stringWidth` measurement (SpinnerAnimationRow:135). Glimmer
  // window sweeps across the visible message columns; CJK chars count
  // as 2 columns so the cycle stays in sync with the rendered layout.
  const glimmerMessageWidth = stringWidth(message);
  const glimmerSpeed = mode === "requesting" ? SPINNER_CLOCK_MS : 200;
  const cycleLength = glimmerMessageWidth + 20;
  const cyclePosition = Math.floor(time / glimmerSpeed);
  const glimmerIndex = reducedMotion
    ? -100
    : mode === "requesting"
      ? (cyclePosition % cycleLength) - 10
      : glimmerMessageWidth + 10 - (cyclePosition % cycleLength);
  const flashOpacity = reducedMotion ? 0 : mode === "tool-use" ? (Math.sin(time / 1000 * Math.PI) + 1) / 2 : 0;

  // CC `useStalledAnimation` hook (SpinnerAnimationRow:127-130). Replaces
  // the older `stalledIntensity()` helper — same semantic (red fade after
  // 3s of no new tokens, 2s ramp) but driven by the shared animation
  // clock so it slows down when the terminal is blurred.
  const currentResponseLength = spinnerActivity.responseChars;
  const { stalledIntensity: stalled } = useStalledAnimation(time, currentResponseLength, mode === "tool-use", reducedMotion);

  // CC token counter smooth animation (SpinnerAnimationRow:142-159). The
  // counter eases toward the live value rather than snapping — small gaps
  // step 3 tokens, medium gaps step 15% of the gap, large gaps step 50.
  // Stored in a ref so it persists across renders without re-triggering
  // the parent. Snap on reducedMotion.
  const tokenCounterRef = React.useRef(currentResponseLength);
  if (reducedMotion) {
    tokenCounterRef.current = currentResponseLength;
  } else {
    const gap = currentResponseLength - tokenCounterRef.current;
    if (gap > 0) {
      let increment: number;
      if (gap < 70) increment = 3;
      else if (gap < 200) increment = Math.max(8, Math.ceil(gap * 0.15));
      else increment = 50;
      tokenCounterRef.current = Math.min(tokenCounterRef.current + increment, currentResponseLength);
    }
  }
  const tokens = Math.round(tokenCounterRef.current / 4);

  // CC status row assembly (SpinnerAnimationRow:202-225). Verb is
  // shown unconditionally; suffix parts (elapsed · tokens · thinking)
  // are added in display order, gated on available terminal width so a
  // narrow terminal hides the less-important pieces.
  const timerText = formatDuration(time);
  const showTimerAndTokens = verbose || time > SHOW_TOKENS_AFTER_MS;
  const messageWidth = glimmerMessageWidth + 2;
  const sepWidth = 3; // " · " CC
  const availableSpace = columns - messageWidth - 5;
  // CC parity: compaction suppresses all status suffix (no timer/tokens/thinking).
  const isCompacting = phase === "compacting";
  const showTimer = !isCompacting && showTimerAndTokens && availableSpace > timerText.length;
  const tokensText = showTimer && tokens > 0 ? `${formatNumber(tokens)} tokens` : null;
  const showTokens = tokensText != null && availableSpace > timerText.length + sepWidth + tokensText.length;
  const showThinking = mode === "thinking";
  const thinkingOnly = showThinking && !showTimer && !showTokens;

  // CC SpinnerAnimationRow:172 — `thinking${effortSuffix}` ("thinking with
  // max effort"). Reads the mirrored store (seeded by /effort, the picker and
  // the EffortNotice fetch) so the 50ms clock never touches disk; empty when
  // effort is auto/unset (CC `getEffortSuffix`).
  const effortSuffix = getEffortSuffix(getStoredEffort());

  // CC SpinnerAnimationRow:202-225 — mode glyph is inline with tokens,
  // not a separate prefix. The status parts are: suffix, timer, [mode↓]tokens, thinking.
  const status = (
    <Byline>
      {showTimer ? <Text dimColor>{timerText}</Text> : null}
      {showTokens ? (
        <Box flexDirection="row">
          <SpinnerModeGlyph mode={mode} />
          <Text dimColor>{tokensText}</Text>
        </Box>
      ) : null}
      {showThinking ? (
        <Text color={def.color}>thinking{effortSuffix}</Text>
      ) : null}
    </Byline>
  );
  const wrapped = thinkingOnly
    ? <Text dimColor>({status})</Text>
    : showTimer || showTokens || showThinking
      ? <><Text dimColor>(</Text>{status}<Text dimColor>)</Text></>
      : null;

  // Compaction layout: ✽ Compacting conversation…
  //   ▰▱▱▱▱… 3%
  // Spinner glyph + message on row 1; a ▰/▱ parallelogram bar (filled count
  // = round(ratio*width)) + percentage on row 2, indented to align under
  // the message. Filled ▰ in the phase color, empty ▱ dim.
  const barWidth = Math.max(8, Math.min(40, Math.floor((columns ?? 80) * 0.4)));
  const ratio = Math.min(1, Math.max(0, compactionProgress));
  // CC SpinnerAnimationRow: a single flexWrap row - SpinnerGlyph + GlimmerMessage
  // + status suffix. Compaction is the one exception (a second row for the bar).
  if (isCompacting) {
    return (
      <Box flexDirection="column" marginTop={1} width="100%">
        <Box flexDirection="row" flexWrap="wrap">
          <SpinnerGlyph frame={frameAt(time)} color={def.color} stalled={stalled} reducedMotion={reducedMotion} time={time} />
          <Text color={def.color}> {message}</Text>
        </Box>
        <Box flexDirection="row" paddingLeft={2}>
          <Text color={def.color}>{"▰".repeat(Math.round(ratio * barWidth))}</Text>
          <Text dimColor>{"▱".repeat(barWidth - Math.round(ratio * barWidth))}</Text>
          <Text color={def.color}> {Math.round(ratio * 100)}%</Text>
        </Box>
      </Box>
    );
  }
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
      {wrapped}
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
