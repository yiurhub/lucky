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
import { BootScreen, type BootPhase, type BootSub, type BootLogLine } from "./BootScreen.js";
import { startup, setBootRendererMounted } from "@/utils/logger.js";

/** The logger's phase state — same shape as the one in logger.ts,
 *  re-declared here so this file doesn't need to import internal
 *  types. The renderer is read-only over the Map. */
interface SubState { id: number; label: string; detail?: string; ratio?: number; state: "run" | "ok" | "fail"; frame: number }
interface PhaseState { label: string; detail?: string; frame: number; started: number; done?: { ok: boolean; ms: number; summary?: string }; subs: Map<number, SubState>; nextSubId: number }
type ActiveMap = Map<symbol, PhaseState>;

interface BootAppProps {
  getPhases: () => ActiveMap;
  meta?: { persona?: string; model?: string; port?: number };
}

function BootApp({ getPhases, meta }: BootAppProps): React.ReactElement {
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
          started: p.started,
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
      <BootScreen phases={map} frame={frame} logs={logs} meta={meta} />
    </>
  );
}

let instance: Instance | null = null;

/** Mount the boot screen. Pass the logger's `getActivePhases()`
 *  accessor so the React tree can read the live phase state. Flips
 *  `bootRendererMounted` so captureBootLog knows to buffer-only (no
 *  stdout mirror beside the animation). Idempotent. */
export function mountBoot(getPhases: () => ActiveMap, meta?: { persona?: string; model?: string; port?: number }): void {
  if (instance) return;
  setBootRendererMounted(true);
  instance = render(<BootApp getPhases={getPhases} meta={meta} />);
}

/** Unmount the boot screen. The next stdout write lands on the main
 *  screen buffer (where the caller can print the "ready" summary
 *  card). Clears `bootRendererMounted` so runtime captureBootLog
 *  calls mirror to stdout again. Idempotent. */
export function unmountBoot(): void {
  if (!instance) return;
  instance.unmount();
  instance = null;
  setBootRendererMounted(false);
}
