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
import React, { useMemo, useState, useSyncExternalStore } from "react";
import { render, type Instance } from "ink";
import { BootScreen, type BootPhase, type BootSub, type BootLogLine } from "./BootScreen.js";
import { ClockProvider } from "../ink/components/ClockContext.js";
import {
  setBootRendererMounted,
  subscribeBoot,
  getBootSnapshot,
  type SnapshotPhase as Phase,
  type SnapshotSub as Sub,
} from "@/utils/logger.js";

export interface BootMeta { persona?: string; model?: string; port?: number }

/** Single shared meta slot — mountBoot sets it, updateBootMeta overwrites
 *  it post-mount. The set hook below is wired as React's useState seed so
 *  updates drive a re-render through the same BootApp instance. */
let metaSlot: BootMeta = {};

interface BootAppProps {
  metaTick: number;
}

function BootApp({ metaTick }: BootAppProps): React.ReactElement {
  const snap = useSyncExternalStore(subscribeBoot, getBootSnapshot);
  // metaTick in deps so updateBootMeta() forces a re-render even if the
  // value didn't change (rare — same value twice shouldn't normally happen).
  const _ = metaTick;

  const map = useMemo(() => {
    const m = new Map<symbol, BootPhase>();
    snap.phases.forEach((p, i) => m.set(Symbol(i), toBootPhase(p)));
    return m;
  }, [snap.phases]);

  const logs: BootLogLine[] = snap.logs;

  return (
    <>
      <BootScreen phases={map} logs={logs} meta={metaSlot} frame={snap.frame} />
    </>
  );
}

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
let setMetaTick: ((n: number) => void) | null = null;
let metaTick = 0;

/** Mount the boot screen synchronously. Returns immediately — no I/O,
 *  no waiting for persona/model/port. Pass those via `updateBootMeta()`
 *  after the lookup completes; the next re-render folds them into the
 *  headline. Idempotent. */
export function mountBoot(): Instance {
  if (instance) return instance;
  setBootRendererMounted(true);
  instance = render(<ClockProvider><BootAppWithTick /></ClockProvider>, { concurrent: true, incrementalRendering: true });
  return instance;
}

/** Wrapper component so React owns the metaTick useState and we can read
 *  its setter from outside (mountBoot stores it in `setMetaTick`).
 *  Without the indirection, updateBootMeta would have to bypass React. */
function BootAppWithTick(): React.ReactElement {
  const [tick, setTick] = useState(0);
  setMetaTick = setTick;
  return <BootApp metaTick={tick} />;
}

/** Push updated meta (persona / model / port) into the mounted screen.
 *  Must be called after mountBoot(). Cheap — one React state update. */
export function updateBootMeta(meta: BootMeta): void {
  metaSlot = meta;
  metaTick++;
  setMetaTick?.(metaTick);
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
  setMetaTick = null;
  // Ink parks the cursor at the end of the frozen frame's last row with
  // no trailing newline, so the next stdout write (a runtime pino line,
  // or the shutdown "[Cron] Stopped …" log) glues onto that row.
  // Terminate the frame so later logs start on their own line.
  process.stdout.write("\n");
}