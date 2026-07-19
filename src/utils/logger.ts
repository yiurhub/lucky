import { join, dirname } from "path";
import { existsSync, mkdirSync } from "fs";
import pino, { type Logger } from "pino";
import { getLuckyDir } from "@/config/index.js";

const prettyPrint = process.env.NODE_ENV !== "production";

/** Stdout logger — pretty-prints in dev, raw JSON in production.
 *  Cluster workers detect `LUCKY_WORKER_LOG_FILE` and route pino
 *  writes directly to that file via SonicBoom (no stdout, no
 *  pino-pretty transport, no fd 1 leak). */
export default function logger(name: string) {
  const workerFile = process.env.LUCKY_WORKER_LOG_FILE;
  if (workerFile) {
    // SonicBoom writes via fs — bypasses the worker's stdout/fd 1
    // entirely, so the parent TTY never receives a single byte.
    try {
      return pino({ name: `lucky:${name}` }, pino.destination(workerFile)) as unknown as ReturnType<typeof pino>;
    } catch {
      // Fallback if the destination can't be opened (rare) — keeps
      // the worker functional without crashing.
    }
  }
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

/** The logger function's return type — exported so callers (e.g. the plugin
 *  contract) can name it without value-importing this module. */
export type LuckyLogger = ReturnType<typeof logger>;

// ── Startup banner ───────────────────────────────────────────────────
// Unified boot trail — one `lucky` tag, consistent glyphs, dim detail —
// replacing the scattered console.log banners in bootstrap/server/index
// (a mix of ✓ / 🟢 / plain text with no common prefix). Plain ANSI; the
// entry point already forces the Windows console to UTF-8 + VT processing.
// Structured per-service logs still go through pino above. Stripped to
// plain text when NODE_ENV=production (mirrors the pino pretty-print gate).
const PRETTY = process.env.NODE_ENV !== "production";
// The process accumulates listeners from our own code (4 cron + 4 mcp +
// 2 server SIGINT/SIGTERM + Ink's stdin/resize = 11+) AND from npm
// dependencies on `lucky serve` — pino-roll's worker thread, the
// @langchain/mcp-adapters MultiServerMCPClient per-server cleanup, Ink's
// stdin/raw-mode reset, and readline all register a `process.on('exit')`
// or other event listener, totaling ~21 on a clean `lucky serve` start.
// The default MaxListeners=10 fires on the first one. Bump to 50 to
// keep `lucky serve` quiet; if a future bump crosses 50, trace with
// `node --trace-warnings .../lucky serve` to identify the new contributor.
process.setMaxListeners(50);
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
  // Ink owns stdout while the boot screen is mounted — a raw write here
  // interleaves with the animation frame. Skip in animated mode; the same
  // calls still print when no renderer is mounted (CI / LUCKY_ANIM=0),
  // where they are the only visual feedback.
  if (bootRendererMounted) return;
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
/** Snapshot shapes the boot screen reads via useSyncExternalStore.
 *  Defined here so the Ink side can import a single source of truth
 *  rather than re-declaring structural types. */
export interface SnapshotSub { label: string; detail?: string; ratio?: number; state: "run" | "ok" | "fail" }
export interface SnapshotPhase { label: string; detail?: string; started: number; done?: { ok: boolean; ms: number; summary?: string }; subs: Map<number, SnapshotSub> }
export interface SnapshotLog { t: number; tag?: string; text: string }
export interface Snapshot { phases: SnapshotPhase[]; logs: SnapshotLog[]; frame: number }
/** Event-driven subscription for the boot screen. notify() advances
 *  `bootVersion`; useSyncExternalStore's snapshot rebuilds once per
 *  advance and the cache returns the same reference until then, so
 *  no-op re-renders are skipped. Replaces the 80ms polling wheel —
 *  a mutation made by reporter.ok() / captureBootLog() / phase-setup
 *  return reaches React on the SAME tick, not the next 80ms later. */
const bootSubscribers = new Set<() => void>();
let bootVersion = 0;
function notify(): void { bootVersion++; for (const s of bootSubscribers) s(); }
/** Register a listener that fires on every state mutation. The boot
 *  screen calls this through useSyncExternalStore; tests can use it
 *  to assert "after reporter.ok the snapshot reflects the change". */
export function subscribeBoot(listener: () => void): () => void {
  bootSubscribers.add(listener);
  return () => { bootSubscribers.delete(listener); };
}
// After the last phase resolves, the user wants a one-shot summary
// (the "tree of ✓" at the bottom). Bootstrap records the
// (label, summary) of every phase here; renderSummary() reads it.
const phaseHistory: Array<{ label: string; ms: number; ok: boolean; summary?: string }> = [];
// Unified boot-time log channel. Subsystems (Live2D, Cron file-watch,
// skill install, …) that still write a stray `console.log` during the
// boot window push their line through `captureBootLog(tag, text)` so
// it lands in the BootScreen's trailing "logs" section instead of
// mixing into stdout alongside the animation frames. Capped at
// `BOOT_LOG_LIMIT` so a chatty subsystem can't push the screen
// around; oldest entries are dropped on overflow. Reset by
// `stopAnim()` (TUI) and after the summary card prints (server).
const BOOT_LOG_LIMIT = 4;
const bootLog: Array<{ t: number; tag: string; text: string }> = [];
/** Per-phase visual floor — a phase animates for at least this long
 *  before its done-state may render, so instant init steps (directory
 *  ensures, config parse) don't flash a finished bar in a single
 *  frame. Real init still completes at full speed; only the render
 *  waits. Picked above the 300ms "needs feedback" threshold. */
export const PHASE_MIN_VISUAL_MS = 600;
/** Whether the Ink boot screen currently owns the visual channel.
 *  captureBootLog always buffers (for the in-boot log tail); it also
 *  mirrors to stdout only when no renderer is mounted, so runtime
 *  events (cron file-watch reloaded, …) stay visible after boot. */
let bootRendererMounted = false;
export function setBootRendererMounted(v: boolean): void { bootRendererMounted = v; }
/** Cached snapshot for useSyncExternalStore. Returns the SAME reference
 *  until `bootVersion` advances (next notify()), so React's identity
 *  check short-circuits no-op re-renders. The boot screen polls this
 *  on every commit; without caching, every render would allocate a
 *  fresh `phases[]` + `Map<…>` tree and force Ink to re-diff rows
 *  that haven't actually changed. */
let cachedBootSnapshot: Snapshot | null = null;
let cachedBootVersion = -1;
export function getBootSnapshot(): Snapshot {
  if (bootVersion === cachedBootVersion && cachedBootSnapshot) return cachedBootSnapshot;
  const phases: SnapshotPhase[] = [];
  for (const [, p] of activePhases) {
    phases.push({
      label: p.label,
      detail: p.detail,
      started: p.started,
      done: p.done,
      subs: new Map<number, SnapshotSub>(
        [...p.subs.entries()].map(([k, s]) => [k, { label: s.label, detail: s.detail, ratio: s.ratio, state: s.state }]),
      ),
    });
  }
  cachedBootSnapshot = {
    phases,
    logs: bootLog.slice(-BOOT_LOG_LIMIT).map((l) => ({ t: l.t, tag: l.tag, text: l.text })),
    frame: bootVersion,
  };
  cachedBootVersion = bootVersion;
  return cachedBootSnapshot;
}
/** Reset the snapshot cache (test-only — fresh state, no subscribers yet). */
export function resetBootSnapshot(): void { cachedBootSnapshot = null; cachedBootVersion = -1; }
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
  /** Resets the boot clock. The visual banner is rendered by the
   *  Ink boot screen (mounted via `mountBoot()` in the boot renderer)
   *  — no stdout side-effect here, so the banner never appears twice
   *  (once as ANSI text, once as an Ink component). Non-mounted callers
   *  (CI, log capture, programmatic use) see a single dim placeholder line. */
  banner: (subline = "starting up"): void => {
    bootStarted = Date.now();
    if (!PRETTY) { process.stdout.write(`lucky — ${subline}\n`); return; }
    if (process.env.LUCKY_ANIM === "0") process.stdout.write(`${c(A.dim)}lucky — ${subline}${r}\n`);
  },
  /** The end-of-boot summary — a tree of the recorded phase results,
   *  followed by the multiline "ready" pointer (docs/chat/tts urls).
   *  The tree uses unicode branch characters and gradient text on
   *  the headline so it reads as a final card, not a log dump.
   *  Also tears down the live renderer's tick so the printed card
   *  isn't overwritten by the next animation frame. */
  summary: (url: string, totalMs: number): void => {
    // Plain-text path only (CI / no TTY): the full card — gradient ready
    // headline, the phase tree, then the endpoints. The animated path
    // renders all of this inside the boot screen's frozen frame instead,
    // so server.ts skips this call entirely when animation is on.
    const lines: string[] = [];
    const head = totalMs >= 1000 ? `${(totalMs / 1000).toFixed(1)}s` : `${totalMs}ms`;
    const headWord = ` ✓ ready in ${head} `;
    lines.push(PRETTY ? gradient(headWord, 140, 200, 0) : headWord);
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
  /** Resolve once EVERY phase — including fire-and-forget background
   *  ones (MCP handshake, mem0 probe, skill load) — has reached its
   *  done state AND passed the visual floor. The server entry point
   *  awaits this before tearing down the boot screen so a slow
   *  background phase still gets its ✓ rendered instead of the screen
   *  freezing on its last "connecting" frame with the late result
   *  leaking to stdout beside it. The HTTP listener binds before this
   *  wait, so a long handshake doesn't gate the port. */
  whenIdle: (): Promise<void> => {
    if (activePhases.size === 0) return Promise.resolve();
    const allDone = () => [...activePhases.values()].every((p) =>
      p.done && (Date.now() - p.started) >= PHASE_MIN_VISUAL_MS);
    if (allDone()) return Promise.resolve();
    return new Promise((resolve) => {
      const watch = setInterval(() => {
        if (activePhases.size === 0 || allDone()) { clearInterval(watch); resolve(); }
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
  phase: async (label: string, setup: (report: PhaseReporter) => Promise<unknown> | void, opts?: string | { detail?: string }): Promise<void> => {
    const detail = typeof opts === "string" ? opts : opts?.detail;
    // No more isInteractive() gate here — the bootstrap path always
    // populates state into activePhases, and the Ink boot screen
    // (or the no-op no-renderer case) decides whether to draw it.
    // The non-TTY / no-Ink-mounter case just leaves state orphaned,
    // which is what we want (no animation, no leak).
    const key = Symbol(label);
    const state: PhaseState = { label, detail, frame: 0, started: Date.now(), subs: new Map(), nextSubId: 1 };
    activePhases.set(key, state);
    notify();
    let phaseSummary: string | undefined;
    const report: PhaseReporter = Object.assign(
      (l: string, d?: string) => {
        const id = state.nextSubId++;
        state.subs.set(id, { id, label: l, detail: d, state: "run", frame: 0 });
        notify();
        return id;
      },
      {
        ok:    (id: number, d?: string) => { const s = state.subs.get(id); if (s) { s.state = "ok"; if (d !== undefined) s.detail = d; notify(); } },
        fail:  (id: number, d?: string) => { const s = state.subs.get(id); if (s) { s.state = "fail"; if (d !== undefined) s.detail = d; notify(); } },
        detail:(id: number, d: string)  => { const s = state.subs.get(id); if (s) { s.detail = d; notify(); } },
        progress: (id: number, ratio: number, d?: string) => { const s = state.subs.get(id); if (s) { s.ratio = Math.max(0, Math.min(1, ratio)); if (d !== undefined) s.detail = d; notify(); } },
        summary: (text: string) => { phaseSummary = text; notify(); },
      },
    );
    try {
      await setup(report);
      const ms = Date.now() - state.started;
      const sumText = phaseSummary ?? (ms >= 200 ? `${ms}ms` : undefined);
      state.done = { ok: true, ms, ...(sumText ? { summary: sumText } : {}) };
      phaseHistory.push({ label, ms, ok: true, ...(phaseSummary ? { summary: phaseSummary } : {}) });
      notify();
    } catch (e: any) {
      // Keep the phase in activePhases with done.ok=false (rather than
      // delete it) so the boot screen renders its red failStrip — a
      // failed init step must be visible in the live trail, not silently
      // dropped. whenIdle still resolves once the visual floor passes
      // (done is set). The warn line covers the non-animated paths.
      const msg = e?.message ?? String(e);
      const ms = Date.now() - state.started;
      state.done = { ok: false, ms, summary: msg };
      phaseHistory.push({ label, ms, ok: false, summary: msg });
      startup.warn(`${label} init failed`, msg);
      notify();
      return;
    }
    // No eviction timer — the Ink renderer keeps the completed
    // phase on screen until unmountBoot() drops the whole tree.
    // whenIdle() checks `activePhases.size > 0` for "anything in
    // flight" — completed phases count as in-flight until the
    // caller (server.ts) calls unmountBoot() right before
    // summary(). That keeps the trail complete in the final tree.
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
    // No-op now: the Ink boot screen (mounted by the caller via
    // mountBoot()) owns its own unmount lifecycle. Kept for API
    // symmetry with the old ANSI renderer so callers don't have to
    // know which one is in play.
    activePhases.clear();
  },
  /** Live snapshot of the phase tree. Kept for non-Ink callers (tests,
   *  CLI introspection) — the boot screen subscribes via useSyncExternalStore
   *  + getBootSnapshot instead, which gives it a stable, immutable snapshot
   *  per notify() tick. Read-only contract — callers MUST NOT mutate the
   *  returned Map (use the phase/ok/fail/progress/summary API instead). */
  getActivePhases: (): typeof activePhases => activePhases,
  /** Snapshot of the unified boot-time log buffer. The Ink boot
   *  screen renders the trailing few lines beneath the phases so
   *  stray subsystem output (Live2D skip-extract, Cron file-watch
   *  reload, etc.) doesn't show up in stdout alongside the
   *  animation. Buffer is capped; oldest entries roll off. */
  getBootLogs: (): typeof bootLog => bootLog,
};

/** Push a stray boot-time log line into the unified channel. Tag
 *  is a short subsystem prefix shown in dim brackets (e.g. "live2d",
 *  "cron", "skill"). While the boot screen is mounted the line only
 *  enters the buffer (rendered as the in-boot log tail, no stdout
 *  noise beside the animation). Once unmounted — or never mounted
 *  (TUI / CLI / CI) — the line ALSO mirrors to stdout so runtime
 *  events stay visible to the operator. */
export function captureBootLog(tag: string, text: string): void {
  bootLog.push({ t: Date.now(), tag, text });
  if (bootLog.length > BOOT_LOG_LIMIT) bootLog.splice(0, bootLog.length - BOOT_LOG_LIMIT);
  if (!bootRendererMounted) process.stdout.write(`${c(A.dim)}[${tag}] ${text}${r}\n`);
  notify();
}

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