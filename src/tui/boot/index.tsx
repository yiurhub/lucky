// Boot animation — event-driven, not polled.
//
// The Ink boot screen used to poll `activePhases` on a fixed 80ms
// `setInterval` and re-snapshot the whole tree on every tick. That's
// not "async rendering" — it's just polling wearing Ink's clothes:
// every mutation made by reporter.ok() / captureBootLog() / a phase
// finishing sat in the dark for up to 80ms before the animation
// caught up, and the constant re-allocation churned the React tree
// even when nothing had changed.
//
// This file now uses Ink's actual async-rendering primitives:
//
//   - `useSyncExternalStore(subscribeBoot, getBootSnapshot)` — boot
//     state lives outside React (in logger.ts); mutations notify
//     subscribers on the same tick they're made, the snapshot is
//     cached until the next notify(), so React's identity check
//     short-circuits no-op re-renders. No polling wheel.
//
//   - `render(tree, { concurrent: true, incrementalRendering: true })`
//     — Ink 7's async-rendering primitives. `concurrent: true` opts
//     into React 18 concurrent mode (Suspense / useTransition /
//     useDeferredValue work), `incrementalRendering: true` means each
//     frame only rewrites rows whose output actually changed (a
//     reporter.ok() on one sub now rewrites one row, not the whole
//     screen).
//
// `getPhases` is no longer passed down: the boot screen reads
// directly from the shared store via useSyncExternalStore.
import React, { useMemo, useSyncExternalStore } from "react";
import { render, type Instance } from "ink";
import { BootScreen, type BootPhase, type BootSub, type BootLogLine } from "./BootScreen.js";
import {
  setBootRendererMounted,
  subscribeBoot,
  getBootSnapshot,
  type SnapshotPhase as Phase,
  type SnapshotSub as Sub,
} from "@/utils/logger.js";

interface BootAppProps {
  meta?: { persona?: string; model?: string; port?: number };
}

function BootApp({ meta }: BootAppProps): React.ReactElement {
  // Event-driven: every reporter() / ok() / captureBootLog() / phase-done
  // notifies via subscribeBoot; useSyncExternalStore re-runs the snapshot
  // getter and re-renders on the same tick. The cached snapshot in
  // logger.ts means Object.is returns true when nothing changed — no
  // churn, no flicker.
  const snap = useSyncExternalStore(subscribeBoot, getBootSnapshot);

  // Build phases Map for BootScreen (keyed by index — keys are
  // stable because we re-create the Map every frame, and React
  // reconciliation walks the array by position).
  const map = useMemo(() => {
    const m = new Map<symbol, BootPhase>();
    snap.phases.forEach((p, i) => m.set(Symbol(i), toBootPhase(p)));
    return m;
  }, [snap.phases]);

  const logs: BootLogLine[] = snap.logs;

  return (
    <>
      <BootScreen phases={map} logs={logs} meta={meta} frame={snap.frame} />
    </>
  );
}

/** Bridge Snapshot → BootScreen's view types. Structurally identical,
 *  but keeping the conversion at the boundary means logger.ts can
 *  evolve its snapshot shape without touching BootScreen's rendering
 *  contract. */
function toBootPhase(p: Phase): BootPhase {
  return {
    label: p.label,
    detail: p.detail,
    started: p.started,
    done: p.done,
    subs: new Map<number, BootSub>(
      [...p.subs.entries()].map(([k, s]) => [k, toBootSub(s)]),
    ),
  };
}
function toBootSub(s: Sub): BootSub {
  return { label: s.label, detail: s.detail, ratio: s.ratio, state: s.state };
}

let instance: Instance | null = null;

/** Mount the boot screen. Uses Ink 7's concurrent + incremental-rendering
 *  options so:
 *    - the render is concurrent (React 18 createRoot under the hood,
 *      so useTransition / useDeferredValue work in child components
 *      if they're added later);
 *    - each frame only writes rows whose output changed — a reporter.ok()
 *      on one sub-row now rewrites one row, not the whole screen.
 *  Idempotent: a second call is a no-op. */
export function mountBoot(meta?: { persona?: string; model?: string; port?: number }): Instance {
  if (instance) return instance;
  setBootRendererMounted(true);
  instance = render(<BootApp meta={meta} />, { concurrent: true, incrementalRendering: true });
  return instance;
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
  // Ink parks the cursor at the end of the frozen frame's last row with
  // no trailing newline, so the next stdout write (a runtime pino line,
  // or the shutdown "[Cron] Stopped …" log) glues onto that row.
  // Terminate the frame so later logs start on their own line.
  process.stdout.write("\n");
}