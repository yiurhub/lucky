/** dsh's `modelSelection` fold, standalone: `pending` is the pick
 *  `SessionController.selectModel` logs as a `model/selection` record,
 *  `lastUsed` is what a request actually used (the `request/header`
 *  EpochHeader), and a matching request retires the pending pick. Mirrors
 *  dsh's own `model-selection-projection` for reads that cannot reach the
 *  projection itself — a session no live tree holds.
 *
 *  Dependency-free on purpose: importing the session service drags the process
 *  logger, whose exit hook fails the test runner. */

/** One provider/model/effort pick — dsh's `ModelSelection`. */
export interface Route {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

/** Fold state for one session log: what the last request used, and a later pick
 *  the next request has not consumed yet. */
export interface SelectionState {
  lastUsed?: Route;
  pending?: Route;
}

/** One logged config record as a route; an absent/empty effort is "unset",
 *  never a value (the model's own default applies). */
export function routeOf(config: { provider: string; model: string; reasoningEffort?: unknown }): Route {
  return {
    provider: config.provider,
    model: config.model,
    ...(typeof config.reasoningEffort === 'string' && config.reasoningEffort !== ''
      ? { reasoningEffort: config.reasoningEffort }
      : {}),
  };
}

function sameRoute(a: Route | undefined, b: Route | undefined): boolean {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.provider === b.provider &&
      a.model === b.model &&
      a.reasoningEffort === b.reasoningEffort)
  );
}

/** Advance the fold by one event. Only dsh's two model-selection records move
 *  it; everything else is a no-op. The event catalog is dsh's, so the `data`
 *  of the two records this reads is shaped defensively and a malformed row
 *  folds to nothing. */
export function applySelectionEvent(state: SelectionState, event: { type: string; data?: unknown }): SelectionState {
  const data = event.data as
    | {
        provider?: unknown;
        model?: unknown;
        reasoningEffort?: unknown;
        header?: { config?: { provider?: unknown; model?: unknown; reasoningEffort?: unknown } };
      }
    | undefined;
  if (event.type === 'request/header') {
    const cfg = data?.header?.config;
    if (typeof cfg?.provider !== 'string' || typeof cfg.model !== 'string') return state;
    const lastUsed = routeOf(cfg as { provider: string; model: string; reasoningEffort?: unknown });
    return { lastUsed, pending: sameRoute(state.pending, lastUsed) ? undefined : state.pending };
  }
  if (event.type === 'model/selection') {
    if (typeof data?.provider !== 'string' || typeof data.model !== 'string') return state;
    const pending = routeOf(data as { provider: string; model: string; reasoningEffort?: unknown });
    return sameRoute(state.pending, pending) ? state : { lastUsed: state.lastUsed, pending };
  }
  return state;
}

/** Fold a whole log in order. */
export function foldSelection(events: readonly { type: string; data?: unknown }[]): SelectionState {
  let state: SelectionState = {};
  for (const event of events) state = applySelectionEvent(state, event);
  return state;
}

/** The route the next request will use — dsh's client view (`next`). */
export function nextSelection(state: SelectionState): Route | undefined {
  return state.pending ?? state.lastUsed;
}
