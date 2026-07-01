import { join, dirname } from "path";
import { existsSync, mkdirSync } from "fs";
import pino, { type Logger } from "pino";
import { getLuckyDir } from "@/config/index.js";

const prettyPrint = process.env.NODE_ENV !== "production";

/** Stdout logger — pretty-prints in dev, raw JSON in production. */
export default function logger(name: string) {
  return pino({
    name: `lucky:${name}`,
    transport: prettyPrint
      ? {
          target: "pino-pretty",
          options: { colorize: true, translateTime: "SYS:standard" },
        }
      : undefined,
  });
}

// ── Startup banner ───────────────────────────────────────────────────
// Unified boot trail — one `lucky` tag, consistent glyphs, dim detail —
// replacing the scattered console.log banners in bootstrap/server/index
// (a mix of ✓ / 🟢 / plain text with no common prefix). Plain ANSI; the
// entry point already forces the Windows console to UTF-8 + VT processing.
// Structured per-service logs still go through pino above. Stripped to
// plain text when NODE_ENV=production (mirrors the pino pretty-print gate).
const PRETTY = process.env.NODE_ENV !== "production";
const A = {
  cyan: "\x1b[36m", green: "\x1b[32m", yellow: "\x1b[33m",
  red: "\x1b[31m", dim: "\x1b[2m", bold: "\x1b[1m", reset: "\x1b[0m",
};
const c = (code: string): string => (PRETTY ? code : "");
const r = c(A.reset);
const TAG = `${c(A.cyan)}${c(A.bold)}lucky${r}`;
// Spinner tick + 4-frame quarter-circle ("Pacman") offset. U+25D0 /
// U+25D3 / U+25D1 / U+25D2 are quarter-circle block elements
// (◐◓◑◒) — universally supported in Windows Terminal, ConEmu,
// iTerm, GNOME Terminal, and any other modern monospace font.
// Earlier drafts used U+2800 braille patterns, but those render
// as empty cells on terminal fonts that don't include the braille
// block (very common on Windows) — the user saw the animation
// running but every spinner frame was invisible. The four
// quarter-circles look distinct, are easy to read, and animate
// as a fast rotating dot when stepped through.
const SPIN_TICK_MS = 80;
const SPIN_FRAMES = 4;
const SPINNER = (i: number): string => "◐◓◑◒"[i % SPIN_FRAMES];

/** ANSI 24-bit foreground for a single grapheme. Empty string in
 *  non-pretty mode. Used by the gradient helper. */
function fg(r: number, g: number, b: number): string { return PRETTY ? `\x1b[38;2;${r};${g};${b}m` : ""; }

/** HSL → RGB. h in [0, 360), s/l in [0, 1]. Standard formula. */
function hsl(h: number, s: number, l: number): [number, number, number] {
  h = ((h % 360) + 360) % 360; const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1)); const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60)       { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else              { r = c; b = x; }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/** Wrap each grapheme of `s` in a foreground color interpolated from
 *  hueA → hueB. Combined with a shifting hue offset (driven by the
 *  spinner tick) the spinner glyph itself animates: not just its
 *  shape, but its color slides through the spectrum every frame.
 *  Pure function over a short string — cheap. */
function gradient(s: string, hueA: number, hueB: number, offset = 0): string {
  if (!PRETTY) return s;
  const out: string[] = [];
  const chars = [...s];
  for (let i = 0; i < chars.length; i++) {
    const t = chars.length === 1 ? 0 : i / (chars.length - 1);
    const h = hueA + (hueB - hueA) * t + offset;
    const [r, g, b] = hsl(h, 0.7, 0.6);
    out.push(fg(r, g, b), chars[i], A.reset);
  }
  return out.join("");
}

/** Progress bar: 24-bit gradient fill (cyan→green) over a dim
 *  background. Width in graphemes. Ratio clamped to [0, 1]. */
function bar(ratio: number, width = 16): string {
  ratio = Math.max(0, Math.min(1, ratio));
  const filled = Math.round(ratio * width);
  if (!PRETTY) return "█".repeat(filled) + "░".repeat(width - filled);
  const out: string[] = [];
  for (let i = 0; i < width; i++) {
    if (i < filled) {
      const t = i / Math.max(1, width - 1);
      const [r, g, b] = hsl(180 + 120 * t, 0.7, 0.6);
      out.push(fg(r, g, b), "█", A.reset);
    } else {
      out.push(c(A.dim), "░", A.reset);
    }
  }
  return out.join("");
}

function stepLine(glyph: string, color: string, label: string, detail?: string, lineEnd: "\n" | "\r\x1b[2K" = "\n"): void {
  const g = `${c(color)}${glyph}${r}`;
  const d = detail ? `  ${c(A.dim)}${detail}${r}` : "";
  process.stdout.write(`${TAG} ${g} ${label}${d}${lineEnd}`);
}

// Multi-phase in-place renderer. Each active phase owns one line (plus
// optional sub-rows for fine-grained progress: mcp's per-server
// connect, ollama's per-model check/pull, knowledge's per-file scan).
// A shared tick redraws the whole stack every frame so concurrent
// phases don't trample each other. Completed phases print a final ✓
// line + their elapsed time (only when it passes 200ms — instant
// finishes stay quiet), then drop out of the active set. Falls back
// to a single write per phase on non-TTY.
//
// Visual treatment — each phase renders as a 2-line block: a thin
// header (tag + spinner + label) above an indented sub-row stack. The
// spinner glyph itself carries a hue-cycling gradient (cyan→magenta,
// phase offset by tick) so motion reads in three layers: shape (each
// tick), color (each 360° cycle), and stream (each new sub-row).
type SubState = { id: number; label: string; detail?: string; ratio?: number; state: "run" | "ok" | "fail"; frame: number };
type PhaseState = { label: string; detail?: string; frame: number; started: number; done?: { ok: boolean; ms: number; summary?: string }; subs: Map<number, SubState>; nextSubId: number };
const activePhases = new Map<symbol, PhaseState>();
// After the last phase resolves, the user wants a one-shot summary
// (the "tree of ✓" at the bottom). Bootstrap records the
// (label, summary) of every phase here; renderSummary() reads it.
const phaseHistory: Array<{ label: string; ms: number; ok: boolean; summary?: string }> = [];
// Should the live renderer (spinner stream + cursor-up redraws)
// actually tick? Two opt-in knobs:
//   LUCKY_ANIM=0  → never animate (CI, log capture, journald)
//   LUCKY_ANIM=1  → always animate, regardless of TTY detection
// Default is "animate if stdout is a real TTY" — which works on
// POSIX and most modern Windows terminals but is unreliable on
// PowerShell/cmd (where `process.stdout.isTTY` is often undefined
// even when the console supports VT, the `chcp 65001` we force at
// startup notwithstanding). The `bin/lucky.mjs` shim sets
// LUCKY_ANIM=1 by default for dev invocations so the user sees
// the boot trail without remembering an env var; the env var still
// wins for explicit overrides.
function isInteractive(): boolean {
  if (!PRETTY) return false;
  if (process.env.LUCKY_ANIM === "0") return false;
  if (process.env.LUCKY_ANIM === "1") return true;
  return Boolean(process.stdout.isTTY);
}

let bootStarted = 0;
let renderHandle: NodeJS.Timeout | undefined;
function scheduleRender(): void {
  if (renderHandle || !isInteractive()) return;
  renderHandle = setInterval(renderStack, SPIN_TICK_MS);
  renderHandle.unref?.();
}
/** Build the rendered string for one row (phase or sub-row). No
 *  trailing newline — callers control framing. */
function rowString(glyph: string, color: string, label: string, suffix: string, indent: string): string {
  const g = color ? `${c(color)}${glyph}${r}` : glyph;
  const d = suffix ? `  ${c(A.dim)}${suffix}${r}` : "";
  return `${TAG} ${indent}${g} ${label}${d}\x1b[2K`;
}
/** Build the rendered string for one phase + its sub-rows. Trailing
 *  newline included — one phase block is one terminal row each. */
function blockString(p: PhaseState): string {
  const out: string[] = [];
  // Hue offset by frame so the gradient itself slides through the
  // spectrum — the spinner feels alive even on a static frame.
  const hueOff = p.frame * 12;
  const glyph = p.done
    ? (p.done.ok ? "✓" : "✗")
    : gradient(SPINNER(p.frame), 180, 300, hueOff);
  const color = p.done ? (p.done.ok ? A.green : A.red) : "";
  out.push(rowString(glyph, color, p.label, p.done ? (p.done.summary ?? `${p.done.ms}ms`) : (p.detail ?? ""), ""));
  for (const s of p.subs.values()) {
    const sHue = s.frame * 12;
    const sGlyph = s.state === "run"
      ? gradient(SPINNER(s.frame), 180, 300, sHue)
      : s.state === "ok" ? "✓" : "✗";
    const sColor = s.state === "run" ? "" : s.state === "ok" ? A.green : A.red;
    // Quantified sub-rows (ollama pulls etc.) render a bar in
    // place of the dim text suffix.
    const suffix = s.ratio !== undefined && s.state === "run"
      ? `${bar(s.ratio)} ${Math.round(s.ratio * 100)}%`
      : s.detail ?? "";
    out.push(rowString(sGlyph, sColor, s.label, suffix, "  "));
  }
  return out.join("\n") + "\n";
}
/** The line count we last emitted to screen. Cursor-up references
 *  this to redraw in place. Reset to 0 when the active set empties
 *  (so the next phase starts on a fresh line) and when banner() is
 *  called (the banner itself is NOT tracked — the renderer takes
 *  over from wherever the cursor lands). */
let renderedLineCount = 0;
function renderStack(): void {
  if (activePhases.size === 0) { clearInterval(renderHandle!); renderHandle = undefined; renderedLineCount = 0; return; }
  // External callers (eviction setTimeout, ok/fail during a setup)
  // may render while the interval is dead. Re-arm so subsequent
  // ticks redraw the same region in place.
  scheduleRender();
  let out = "";
  let newLineCount = 0;
  // First pass: measure how many lines we're about to emit.
  for (const p of activePhases.values()) newLineCount += 1 + p.subs.size;
  if (newLineCount < renderedLineCount) {
    // Evictions since last frame: cursor up to the top of the old
    // region, then redraw only the new (smaller) block, then clear
    // the leftover lines. Without this cleanup the stale rows stay
    // on screen and corrupt the layout.
    const leftover = renderedLineCount - newLineCount;
    out += `\x1b[${renderedLineCount}A`;
    for (const p of activePhases.values()) out += blockString(p);
    for (let i = 0; i < leftover; i++) out += `\x1b[2K\n`; // clear EOL + newline (cursor walks down)
    // Cursor is now at the top of the next-free line — leave it
    // there. The tick fires again immediately and the new content
    // starts on a clean line.
    renderedLineCount = newLineCount;
    process.stdout.write(out);
    return;
  }
  if (renderedLineCount > 0) {
    // Same or growing — cursor up to the top of the previously
    // drawn region, then overwrite in place. \x1b[2K inside each
    // row wipes the previous glyphs so a shrinking label doesn't
    // leave residue.
    out += `\x1b[${renderedLineCount}A`;
  }
  for (const p of activePhases.values()) out += blockString(p);
  renderedLineCount = newLineCount;
  process.stdout.write(out);
}

/** Reporter passed to a phase's setup function. Each call adds (or
 *  updates) one sub-row under the phase's main line; the phase's
 *  renderer takes care of in-place redraws. */
export interface PhaseReporter {
  /** Append a new sub-row in "running" state (spinner). Optional
   *  `detail` shows as a dim suffix. Returns the sub-row id for
   *  later updates via `ok`/`fail`/`detail`/`progress`. */
  (label: string, detail?: string): number;
  /** Mark a previously-reported sub-row as completed. The spinner
   *  morphs to ✓ (green). A fresh `detail` overwrites the suffix. */
  ok(id: number, detail?: string): void;
  /** Mark a previously-reported sub-row as failed. The spinner
   *  morphs to ✗ (red). A fresh `detail` overwrites the suffix. */
  fail(id: number, detail?: string): void;
  /** Update the suffix of a running or completed sub-row in place
   *  (useful for streaming progress like ollama's pull percent). */
  detail(id: number, detail: string): void;
  /** Update a running sub-row's progress ratio (0..1). Renders a
   *  cyan→green gradient bar + percentage in place of the dim
   *  text suffix. Combine with `ok` when finished. */
  progress(id: number, ratio: number, detail?: string): void;
  /** Record a free-form summary line (e.g. "3 servers, 20 tools")
   *  that shows after the phase's ✓ when it completes, and lands
   *  in the final summary tree. */
  summary(text: string): void;
}

export const startup = {
  ok: (label: string, detail?: string): void => stepLine("✓", A.green, label, detail),
  info: (label: string, detail?: string): void => stepLine("•", A.cyan, label, detail),
  warn: (label: string, detail?: string): void => stepLine("!", A.yellow, label, detail),
  fail: (label: string, detail?: string): void => stepLine("✗", A.red, label, detail),
  /** One-time startup banner — a small gradient "lucky" wordmark
   *  inside a thin box, the first line on a fresh terminal. Sets
   *  the visual tone for the rest of the boot trail. Replaced with
   *  a single dim `lucky` tag in non-pretty / non-TTY mode. Also
   *  resets the boot timer used by `summary()`. */
  banner: (subline = "starting up"): void => {
    bootStarted = Date.now();
    if (!PRETTY) { process.stdout.write(`lucky — ${subline}\n`); return; }
    const word = " lucky ";
    // Box interior: 3 spaces of left padding + word + 3 spaces of
    // right padding + 1 separator + 1 space + subline. Build that
    // row, measure its visible length, then pad right with spaces
    // to a fixed width (so the box doesn't grow with subline).
    const sep = "  ";
    const pad = 3;
    const row = `${" ".repeat(pad)}${word}${sep}${subline}${" ".repeat(pad)}`;
    const inner = Math.max(row.length, 28);
    const top = `╭─${"─".repeat(inner)}─╮`;
    const bot = `╰─${"─".repeat(inner)}─╯`;
    const wordGradient = gradient(word, 180, 320, 0);
    const side = c(A.dim);
    // Right-pad the inner row to `inner` chars so the right border
    // aligns regardless of subline length.
    const visibleLen = row.length;
    const rightPad = " ".repeat(Math.max(0, inner - visibleLen));
    process.stdout.write(
      `${side}${top}${r}\n` +
      `${side}│${r}${wordGradient}${side}${sep}${subline}${r}${rightPad}${side}│${r}\n` +
      `${side}${bot}${r}\n\n`,
    );
  },
  /** The end-of-boot summary — a tree of the recorded phase results,
   *  followed by the multiline "ready" pointer (docs/chat/tts urls).
   *  The tree uses unicode branch characters and gradient text on
   *  the headline so it reads as a final card, not a log dump.
   *  Also tears down the live renderer's tick so the printed card
   *  isn't overwritten by the next animation frame. */
  summary: (url: string, totalMs: number): void => {
    if (renderHandle) { clearInterval(renderHandle); renderHandle = undefined; }
    activePhases.clear();
    renderedLineCount = 0;
    const lines: string[] = [];
    const ok = phaseHistory.filter((p) => p.ok).length;
    const total = phaseHistory.length;
    const head = totalMs >= 1000 ? `${(totalMs / 1000).toFixed(1)}s` : `${totalMs}ms`;
    const headWord = ` ✓ ready in ${head} `;
    const headline = PRETTY ? gradient(headWord, 140, 200, 0) : headWord;
    lines.push(headline);
    phaseHistory.forEach((p, i) => {
      const isLast = i === phaseHistory.length - 1;
      const branch = isLast ? "└─" : "├─";
      const glyph = p.ok ? `${c(A.green)}✓${r}` : `${c(A.red)}✗${r}`;
      const dur = p.ms >= 200 ? `  ${c(A.dim)}${p.ms}ms${r}` : "";
      const sum = p.summary ? `  ${c(A.dim)}${p.summary}${r}` : "";
      lines.push(`  ${c(A.dim)}${branch}${r} ${glyph} ${c(A.bold)}${p.label}${r}${sum}${dur}`);
    });
    lines.push("");
    lines.push(`  ${c(A.dim)}docs:  ${url}/docs`);
    lines.push(`  ${c(A.dim)}chat:  ${url}/api/v1/chat`);
    lines.push(`  ${c(A.dim)}tts:   ${url}/api/v1/tts`);
    process.stdout.write(`\n${lines.join("\n")}\n`);
  },
  /** Resolve once no phase is in flight — used by the server entry
   *  point to wait for the background init trail to finish before
   *  printing the "ready" summary, so the tree reflects every phase
   *  outcome (mcp loaded, ollama ready, etc.) and not just the
   *  synchronous ones. The TUI path ignores this and launches
   *  immediately; the spinner stream plays during the gap. */
  whenIdle: (): Promise<void> => {
    if (activePhases.size === 0) return Promise.resolve();
    return new Promise((resolve) => {
      // Not unref'd: the caller is awaiting, so the process is
      // already kept alive by the awaiter. unref would let Node
      // exit between the last eviction and the watcher's next
      // poll, tripping the "unsettled top-level await" warning.
      const watch = setInterval(() => {
        if (activePhases.size === 0) { clearInterval(watch); resolve(); }
      }, 50);
    });
  },
  /** Run an async init step with a per-phase spinner → ✓/! morph +
   *  elapsed-time readout, plus optional sub-rows for fine-grained
   *  progress (mcp's per-server connect, ollama's per-model pull).
   *  The `setup` callback receives a `report` function: call it with
   *  a label to push a running sub-row, then mark it `ok` / `fail` /
   *  `detail` as the work progresses. Each phase occupies its own
   *  line (plus indented sub-rows) so concurrent fire-and-forget
   *  phases never collide on \r. Never throws — rejections become a
   *  warn line. Animation is auto-disabled when stdout isn't a TTY
   *  (CI, pipes, journald) or in production; set `LUCKY_ANIM=1` to
   *  force-enable (some Windows shells mis-detect TTY but still
   *  render VT correctly). */
  phase: async (label: string, setup: (report: PhaseReporter) => Promise<unknown>, detail?: string): Promise<void> => {
    const animated = isInteractive();
    if (!animated) { try { await setup((() => 0) as unknown as PhaseReporter); } catch (e: any) { startup.warn(`${label} init failed`, e?.message ?? String(e)); } return; }
    const key = Symbol(label);
    const state: PhaseState = { label, detail, frame: 0, started: Date.now(), subs: new Map(), nextSubId: 1 };
    activePhases.set(key, state);
    scheduleRender();
    const tick = setInterval(() => {
      state.frame++;
      for (const s of state.subs.values()) if (s.state === "run") s.frame++;
    }, SPIN_TICK_MS);
    tick.unref?.();
    let phaseSummary: string | undefined;
    const report: PhaseReporter = Object.assign(
      (l: string, d?: string) => {
        const id = state.nextSubId++;
        state.subs.set(id, { id, label: l, detail: d, state: "run", frame: 0 });
        return id;
      },
      {
        ok:    (id: number, d?: string) => { const s = state.subs.get(id); if (s) { s.state = "ok"; if (d !== undefined) s.detail = d; } },
        fail:  (id: number, d?: string) => { const s = state.subs.get(id); if (s) { s.state = "fail"; if (d !== undefined) s.detail = d; } },
        detail:(id: number, d: string)  => { const s = state.subs.get(id); if (s) s.detail = d; },
        progress: (id: number, ratio: number, d?: string) => { const s = state.subs.get(id); if (s) { s.ratio = Math.max(0, Math.min(1, ratio)); if (d !== undefined) s.detail = d; } },
        summary: (text: string) => { phaseSummary = text; },
      },
    );
    try {
      await setup(report);
      clearInterval(tick);
      const ms = Date.now() - state.started;
      const sumText = phaseSummary ?? (ms >= 200 ? `${ms}ms` : undefined);
      state.done = { ok: true, ms, ...(sumText ? { summary: sumText } : {}) };
      // Record for the final summary tree (printed by startup.summary()).
      phaseHistory.push({ label, ms, ok: true, ...(phaseSummary ? { summary: phaseSummary } : {}) });
      renderStack();
    } catch (e: any) {
      clearInterval(tick);
      const msg = e?.message ?? String(e);
      activePhases.delete(key);
      phaseHistory.push({ label, ms: Date.now() - state.started, ok: false, summary: msg });
      startup.warn(`${label} init failed`, msg);
      renderStack();
      return;
    }
    // Leave a completed phase on screen for one more tick (so the
    // ms readout is visible), then evict it. Not unref'd: the
    // server path is awaiting whenIdle, and the eviction is what
    // drives activePhases.size to 0 — letting it get culled by
    // the process-exit heuristic would hang the boot summary.
    setTimeout(() => { activePhases.delete(key); renderStack(); }, SPIN_TICK_MS * 2);
  },
  /** Boot clock — set by banner(). The server's ready summary uses
   *  this to report "ready in X.Xs". Exposed as a getter so callers
   *  don't have to await anything; if banner() hasn't been called
   *  yet (defensive — shouldn't happen in practice) the result is 0. */
  get bootStarted(): number { return bootStarted; },
  /** Stop the live renderer's tick + evict any remaining phases from
   *  the screen. The TUI calls this immediately before mounting
   *  Ink so the boot animation's interval doesn't keep redrawing
   *  on the main screen buffer while Ink owns the alt-screen.
   *  The server path doesn't need it — its own summary() already
   *  tears the renderer down. */
  stopAnim: (): void => {
    if (renderHandle) { clearInterval(renderHandle); renderHandle = undefined; }
    activePhases.clear();
    renderedLineCount = 0;
  },
};

const fileLoggerCache = new Map<string, Logger>();

/** Pino instance that writes to `path` with daily + 10 MB rotation,
 *  5 generations kept. Same policy as the per-session audit log; the
 *  only knobs the caller has are the pino `name` (becomes `lucky:<name>`
 *  in every record) and the destination path.
 *
 *  Never throws out of the cache miss path: downstream callers (e.g.
 *  process event bridges) are the LAST line of defence and must not
 *  crash trying to log a previous crash. */
export function fileLogger(name: string, path: string): Logger {
  const cached = fileLoggerCache.get(path);
  if (cached) return cached;
  try {
    const dir = dirname(path);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  } catch { /* pino-roll retries on its own */ }
  const log = pino({
    name: `lucky:${name}`,
    timestamp: pino.stdTimeFunctions.isoTime,
  }, pino.transport({
    target: "pino-roll",
    options: { file: path, size: "10m", frequency: "daily", limit: { count: 5 }, mkdir: true },
  }));
  fileLoggerCache.set(path, log);
  return log;
}

// ----------------------------------------------------------------
// Process-level observability bridge.
//
// One entry point — `installProcessLog` — wires arbitrary `process`
// events into a category-named rotating log file. The events you want
// to capture drive the API: pass `events: ["uncaughtException",
// "unhandledRejection"]` for the catch-all fatal-error sink; pass
// `events: ["SIGINT", "SIGTERM", "beforeExit"]` for shutdown-trail;
// pass any subset for any subsystem. Each category gets its own file,
// its own pino instance, and its own fatal-exit latch so the
// `process.exit(1)` after a captured error can't recurse.
//
// What "capture" means is fixed: structured `{event, name, message,
// stack}` with level=error. What to capture and where it lands is
// per-call. No central `process_error` hardcoding, no separate files
// per subsystem boilerplate — a second `installProcessLog({category,
// events})` call from another subsystem just lands in its own file.
//
// pino-roll is a worker thread, so the LAST line on the way out may
// miss the rotation tick (typically <1s) — acceptable for a crash log.
// ----------------------------------------------------------------

export interface ProcessLogOpts {
  /** Category — drives both the pino instance name and the default file
   *  path. Each subsystem should pick a distinct value
   *  (`'process'` for the global fatal-error sink, `'mcp'` for MCP
   *  transport faults, `'shutdown'` for signal/shutdown trail, etc.)
   *  so its failures land in its own rotated file. */
  category?: string;
  /** Destination file. Defaults to `~/.lucky/logs/<category>.log`. */
  path?: string;
  /** Process events to capture. Defaults to `["uncaughtException",
   *  "unhandledRejection"]` (the fatal-error sink). Pass any subset
   *  of `process` event names — `"SIGINT"`, `"SIGTERM"`, `"SIGHUP"`,
   *  `"beforeExit"`, `"warning"`, etc. */
  events?: string[];
  /** Whether to exit 1 after capturing a fatal event (uncaughtException,
   *  unhandledRejection, exit). Default true. Set false for passive
   *  recorders (signal-trail, etc.) that shouldn't bring the process
   *  down. */
  fatal?: boolean;
  /** Override the 200ms pre-exit drain window for fatal handlers. */
  drainMs?: number;
}

const installedBridges = new Map<string, Set<string>>();
const fatalLatches = new Map<string, boolean>();

/** Install a process-event bridge into a category-named rotating log
 *  file. Idempotent: a second call with the same `category` is a
 *  no-op unless it lists additional `events` — those are merged
 *  into the existing bridge so you don't lose prior subscriptions. */
export function installProcessLog(opts: ProcessLogOpts = {}): void {
  const category = opts.category ?? "process";
  const fatal = opts.fatal ?? true;
  const drainMs = opts.drainMs ?? 200;
  const events = opts.events ?? ["uncaughtException", "unhandledRejection"];
  const path = opts.path ?? join(getLuckyDir(), "logs", `${category}.log`);
  const log = fileLogger(category, path);

  const have = installedBridges.get(category) ?? new Set<string>();
  const fresh = events.filter((e) => !have.has(e));
  if (fresh.length === 0) return;
  fresh.forEach((e) => have.add(e));
  installedBridges.set(category, have);

  const exit = (): void => {
    if (!fatal) return;
    if (fatalLatches.get(category)) { process.exit(1); return; }
    fatalLatches.set(category, true);
    setTimeout(() => process.exit(1), drainMs).unref();
  };

  for (const event of fresh) {
    process.on(event, (payload: unknown) => {
      const err = payload instanceof Error ? payload : new Error(String(payload));
      try {
        log.error(
          { event, name: err.name, message: err.message, stack: err.stack },
          "process_log",
        );
      } catch { /* logger broken — don't recurse */ }
      console.error(`\n[lucky] ${category}/${event}: ${err.message}`);
      exit();
    });
  }
}

const processListeners = new Set<[string, string]>();
/** Subscribe a (category, event) pair to a handler on `process` exactly
 *  once. Without this, modules that register exit/SIGINT handlers at
 *  top level (cron, mcp-client) accumulate duplicate listeners on
 *  every reload / HMR cycle / `serve` re-entry, tripping Node's
 *  MaxListeners=10 warning. Mirrors the dedupe inside
 *  installProcessLog so any process-level hook in the codebase has one
 *  place to go. Returns true if the listener was actually registered. */
export function onceProcessOn(category: string, event: NodeJS.Signals | "beforeExit" | "uncaughtException" | "unhandledRejection" | "warning", handler: (...args: any[]) => void): boolean {
  const key: [string, string] = [category, event as string];
  if (processListeners.has(key)) return false;
  processListeners.add(key);
  process.on(event as any, handler);
  return true;
}