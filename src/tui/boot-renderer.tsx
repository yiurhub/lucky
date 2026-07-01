// Ink-based boot renderer. Mounts a single <BootScreen> instance
// that polls the logger's `activePhases` Map every frame and re-renders
// the whole phase tree via React reconciliation. Ink writes to the
// alt-screen via its own ConPTY-safe output pipeline, so this works
// on Windows Terminal / PowerShell where bare-ANSI cursor-up + clear-
// EOL + immediate redraw trips the ConPTY batched-write optimisation
// and the user sees blank lines.
//
// The renderer is opt-in: callers (server.ts) call mountBoot() AFTER
// initCoreServices() has been kicked off, and unmountBoot() + a plain
// stdout summary card after whenIdle() resolves. If never mounted
// (e.g. TUI mode, or a non-interactive CI run), logger.phase() still
// records state into activePhases — nothing renders, nothing breaks.
import React, { useEffect, useState } from "react";
import { render, type Instance } from "ink";
import { BootScreen, BootBanner, type BootPhase, type BootSub, type BootLogLine } from "./BootScreen.js";
import { startup, captureBootLog } from "@/utils/logger.js";

/** The logger's phase state — same shape as the one in logger.ts,
 *  re-declared here so this file doesn't need to import internal
 *  types. The renderer is read-only over the Map. */
interface SubState { id: number; label: string; detail?: string; ratio?: number; state: "run" | "ok" | "fail"; frame: number }
interface PhaseState { label: string; detail?: string; frame: number; started: number; done?: { ok: boolean; ms: number; summary?: string }; subs: Map<number, SubState>; nextSubId: number }
type ActiveMap = Map<symbol, PhaseState>;

/** Boot-time stdout interceptor — replaces the original
 *  `console.log` so subsystem chatter (Live2D, Cron file-watch,
 *  skill install) lands in the unified log channel instead of
 *  bleeding onto stdout next to the animation frames. Patches are
 *  restored by `unmountBoot()` so the rest of the runtime uses the
 *  normal console. */
function installBootLogInterceptor(): void {
  const origLog = console.log;
  const origWarn = console.warn;
  (console as any).__luckyOrigLog = origLog;
  (console as any).__luckyOrigWarn = origWarn;
  console.log = (...args: unknown[]): void => {
    captureBootLog("boot", args.map(stringify).join(" "));
  };
  console.warn = (...args: unknown[]): void => {
    captureBootLog("warn", args.map(stringify).join(" "));
  };
}
function uninstallBootLogInterceptor(): void {
  const origLog = (console as any).__luckyOrigLog as typeof console.log | undefined;
  const origWarn = (console as any).__luckyOrigWarn as typeof console.warn | undefined;
  if (origLog) console.log = origLog;
  if (origWarn) console.warn = origWarn;
}
function stringify(v: unknown): string {
  if (typeof v === "string") return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}

interface BootAppProps {
  getPhases: () => ActiveMap;
}

function BootApp({ getPhases }: BootAppProps): React.ReactElement {
  const [phases, setPhases] = useState<BootPhase[]>([]);
  const [frame, setFrame] = useState(0);
  const [logs, setLogs] = useState<BootLogLine[]>([]);

  useEffect(() => {
    // 12fps — slow enough to read, fast enough to feel alive. Re-render
    // is cheap (React diffs over a handful of phase rows) so the frame
    // budget is dominated by Ink's terminal write, not our JS.
    const t = setInterval(() => {
      const snap: BootPhase[] = [];
      for (const [, p] of getPhases()) {
        snap.push({
          label: p.label,
          detail: p.detail,
          done: p.done,
          subs: new Map<number, BootSub>(
            [...p.subs.entries()].map(([k, s]) => [k, { label: s.label, detail: s.detail, ratio: s.ratio, state: s.state }]),
          ),
        });
      }
      setPhases(snap);
      // Snapshot the log buffer separately so React re-renders the
      // log section only when a new line actually arrives — phase
      // ticks alone don't churn that subtree.
      const live = startup.getBootLogs();
      if (live.length !== logs.length || (live.length && logs.length && live[live.length - 1].t !== logs[logs.length - 1].t)) {
        setLogs(live.map((l) => ({ t: l.t, tag: l.tag, text: l.text })));
      }
      setFrame((f) => f + 1);
    }, 80);
    return () => clearInterval(t);
  }, [getPhases, logs.length]);

  // Build a phases Map for BootScreen (keyed by index — keys are
  // stable because we re-create the Map every frame, and React
  // reconciliation walks the array by position).
  const map = new Map<symbol, BootPhase>();
  phases.forEach((p, i) => map.set(Symbol(i), p));

  return (
    <>
      <BootBanner subline="starting up" />
      <BootScreen phases={map} frame={frame} logs={logs} />
    </>
  );
}

let instance: Instance | null = null;

/** Mount the boot screen. Pass the logger's `getActivePhases()`
 *  accessor so the React tree can read the live phase state. Idempotent:
 *  a second call is a no-op (the existing instance keeps rendering). */
export function mountBoot(getPhases: () => ActiveMap): void {
  if (instance) return;
  installBootLogInterceptor();
  instance = render(<BootApp getPhases={getPhases} />);
}

/** Unmount the boot screen. The next stdout write lands on the main
 *  screen buffer (where the caller can print the "ready" summary
 *  card). Idempotent. */
export function unmountBoot(): void {
  if (!instance) return;
  instance.unmount();
  instance = null;
  uninstallBootLogInterceptor();
}
