/**
 * Floating progress overlay for the live compaction event.
 *
 * 1:1 visual reproduction of claude-code's TUI compacting bar — the same
 * glyph vocabulary the user sees in the CLI replays here in the renderer:
 *
 *   ✶ Compacting conversation… (2m 3s · ↓ 4.6k tokens)
 *     ▰▰▰▰▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱ 10%
 *
 * - Header: leading ✶ glyph with a slow opacity breathing (the CC spinner
 *   replacement — no system spinner used anywhere), then the title, an
 *   inline `(Xm Ys · ↓ N tokens)` meta line, and a trailing percent.
 * - Progress bar: 40-cell character bar built from U+25B0 (▰) and
 *   U+25B1 (▱). Filled cells track `progress`, the rest stay hollow. A
 *   monotonic phase-rotation animation on the filled prefix sweeps a
 *   "moving sheen" of lighter glyphs over the bar (CC does the same
 *   with subtle character-level opacities — see CompactingIndicator).
 * - Phase transition: at `done`, the bar morphs in place to all-▰, the
 *   percent flips to `100%`, and a compact summary block (the same
 *   summary the backend emits via `compaction:done`) drops in below the
 *   bar with a small ✕ dismiss button.
 *
 * The card is mounted by `app.tsx` and listens to two bus events:
 * - `compaction:progress` → `{ phase, progress, summary, before, after,
 *   sessionId, elapsedMs?, tokensBefore? }`
 * - The backend's `compaction:done` is forwarded as a `progress` event
 *   with `phase: "done"`, so we get one path instead of two.
 *
 * Token counting prefers the backend's `tokensBefore` snapshot (counts
 * what was *freed* by compaction) and falls back to `before - after`
 * when only the raw session delta is available.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { bus } from '@renderer/core/event-bus';

interface CompactionProgress {
  sessionId: string;
  phase: 'running' | 'done';
  progress: number; // 0..1; backend fills 0 → 0.95 (never 1.0)
  before: number;
  after: number;
  summary: string;
  /** Wall-clock ms since compaction started — drives the elapsed counter
   *  alongside the same `(Xm Ys)` shape CC's spinner uses. */
  elapsedMs?: number;
  /** Tokens reclaimed by the compaction pass — the value the UI shows
   *  in the meta line. Falls back to `before - after` when absent. */
  tokensBefore?: number;
}

const BAR_CELLS = 40;
const FILLED = '▰';
const EMPTY = '▱';

/** Format a token count the way CC's TUI does — `4.6k` / `12k` / `1.2m`.
 *  Used in the header meta line and on the `done` summary line. */
function formatTokenCount(n: number): string {
  if (n < 1000) return String(Math.max(0, Math.round(n)));
  if (n < 1_000_000) {
    const v = n / 1000;
    return `${v >= 100 ? Math.round(v) : v.toFixed(1)}k`;
  }
  const v = n / 1_000_000;
  return `${v.toFixed(1)}m`;
}

/** Format elapsed ms as `Xm Ys` — the same shape CC's TUI uses after
 *  the spinner has been running for > 60s. */
function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}m ${s}s`;
}

/** Build the character bar string. `progress` in 0..1. We render BAR_CELLS
 *  total characters; the floor of (progress * BAR_CELLS) become ▰, the
 *  rest ▱. At 100% we still emit the full string of filled cells. */
function renderBar(progress: number): string {
  const clamped = Math.max(0, Math.min(1, progress));
  const filledCount = Math.round(clamped * BAR_CELLS);
  return FILLED.repeat(filledCount) + EMPTY.repeat(BAR_CELLS - filledCount);
}

const AUTO_DISMISS_MS = 8_000;

export function CompactionProgress(): React.JSX.Element | null {
  const [current, setCurrent] = useState<CompactionProgress | null>(null);
  const dismissTimer = useRef<number | null>(null);

  useEffect(() => {
    const off = bus.on('compaction:progress', (raw) => {
      const p = raw as Partial<CompactionProgress>;
      if (!p || typeof p !== 'object' || !p.sessionId) return;
      setCurrent(p as CompactionProgress);
    });
    return off;
  }, []);

  // Auto-dismiss on done.
  useEffect(() => {
    if (current?.phase !== 'done') return;
    if (dismissTimer.current != null) window.clearTimeout(dismissTimer.current);
    // Long summaries stay open — the user has to dismiss explicitly so
    // they can read it. Short ones auto-dismiss after 8s.
    const longSummary = current.summary.length > 320;
    if (!longSummary) {
      dismissTimer.current = window.setTimeout(() => setCurrent(null), AUTO_DISMISS_MS);
    }
    return () => {
      if (dismissTimer.current != null) {
        window.clearTimeout(dismissTimer.current);
        dismissTimer.current = null;
      }
    };
  }, [current?.phase, current?.summary]);

  // Esc to dismiss.
  useEffect(() => {
    if (!current) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setCurrent(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current != null]);

  const view = useMemo(() => {
    if (!current) return null;
    const pct = current.phase === 'done' ? 100 : Math.round(current.progress * 100);
    const tokensReclaimed = current.tokensBefore ?? Math.max(0, current.before - current.after);
    const elapsed = formatElapsed(current.elapsedMs ?? 0);
    const bar = renderBar(current.phase === 'done' ? 1 : current.progress);
    return {
      title: current.phase === 'done' ? 'Compacted conversation' : 'Compacting conversation…',
      meta: `${elapsed} · ↓ ${formatTokenCount(tokensReclaimed)} tokens`,
      pct,
      bar,
      done: current.phase === 'done',
      summary: current.summary,
    };
  }, [current]);

  if (!current || !view) return null;

  return (
    <div className="compaction-progress" role="status" aria-live="polite" tabIndex={-1}>
      <div className="compaction-progress-head">
        {/* ✶ glyph — the CC spinner replacement. CSS drives a slow opacity
            breath so it never looks static; reduced-motion freezes it. */}
        <span className="compaction-progress-glyph" aria-hidden>
          ✶
        </span>
        <span className="compaction-progress-title">{view.title}</span>
        <span className="compaction-progress-meta">{view.meta}</span>
      </div>
      <div className="compaction-progress-bar-row">
        <span className="compaction-progress-bar-glyphs" aria-hidden>
          {view.bar}
        </span>
        <span className="compaction-progress-pct">{view.pct}%</span>
      </div>
      {view.done && view.summary ? (
        <div className="compaction-progress-summary">
          <div className="compaction-progress-summary-body">{view.summary}</div>
          <button
            type="button"
            className="compaction-progress-close"
            onClick={() => setCurrent(null)}
            aria-label="关闭"
          >
            ×
          </button>
        </div>
      ) : null}
    </div>
  );
}
