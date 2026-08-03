/** Stream pipe + resume (the lifecycle glue). */
import { registerSuspended, takeSuspended } from "./suspended.js";
import { runTurn, runTurnSync } from "./turn.js";
import type { LoopContext, ParkSignal, ResumeValue, TurnOptions } from "./types.js";
import type { AgentStateType } from "../core/state.js";
import type { StreamChunk } from "../coordinator/types.js";

/** How long an inline park waits for the user's verdict before the turn
 *  aborts (headless run / UI closed). A park is either answered fast or is
 *  never going to be — never pin the turn forever. */
const INLINE_PARK_TIMEOUT_MS = 5 * 60_000;

/** Surface a parked approval to the UI (TUI bus listener / live2d WS bridge)
 *  so a turn with no active chat stream — subagent / cron / task / background
 *  — still renders its approval prompt. In-process TUI subscribes to the bus;
 *  the WS bridge forwards it to the frontend. */
export function emitApprovalPending(sessionId: string, agentName: string | undefined, approvals: ParkSignal["approvals"]): void {
  void import("@/services/bootstrap/events.js").then(({ bus, EVENTS }) => {
    bus.emit(EVENTS.APPROVAL_PENDING, { sessionId, agentName, approvals });
  });
}

/** Strip `ParkSignal` yields from the loop generator: on park, register the
 *  suspended turn and emit the client-facing interrupt, then end this
 *  response (the generator stays alive, suspended at its `await`, held in
 *  `suspended`). Forwards every chunk through `onChunk` (subagent peer
 *  forwarding) and tags with `agentName`.
 *
 *  `inlineParks` mode (subagent / cron / task / background) keeps the SAME
 *  generator alive across an approval instead: it surfaces the approval via
 *  `approval:pending`, registers the turn `inline: true`, and `await`s the
 *  park's promise — the caller keeps iterating after the user decides, so
 *  the turn resumes IN PLACE (CC sync-sub-agent approval bubbling) with no
 *  separate resume stream and no double-iteration. */
function pipeTurn(gen: AsyncGenerator<StreamChunk | ParkSignal, AgentStateType>, sid: string, opts: TurnOptions): AsyncGenerator<StreamChunk, AgentStateType | void> {
  const tag = (c: StreamChunk): StreamChunk => opts.agentName ? ({ ...(c as any), agent: opts.agentName } as StreamChunk) : c;
  return (async function* () {
    while (true) {
      const { value, done } = await gen.next();
      if (done) return value as AgentStateType;
      if (value && (value as ParkSignal).__park) {
        const sig = value as ParkSignal;
        if (opts.inlineParks) {
          emitApprovalPending(sid, opts.agentName, sig.approvals);
          registerSuspended(sid, { gen, resolve: sig.resolve, agentName: opts.agentName, inline: true });
          const timer = setTimeout(() => sig.resolve(undefined), INLINE_PARK_TIMEOUT_MS);
          try { await sig.promise; }
          finally { clearTimeout(timer); }
          continue;
        }
        registerSuspended(sid, { gen, resolve: sig.resolve, agentName: opts.agentName });
        const interrupt: StreamChunk = { type: "interrupt", approvals: sig.approvals, agent: opts.agentName };
        opts.onChunk?.(interrupt);
        yield interrupt;
        return;
      }
      const tagged = tag(value as StreamChunk);
      opts.onChunk?.(tagged);
      yield tagged;
    }
  })();
}

/** Begin a streaming turn. Returns the client-facing generator; parks on the
 *  first approval/ask. */
export function streamTurn(ctx: LoopContext, state: AgentStateType, opts: TurnOptions): AsyncGenerator<StreamChunk> {
  return pipeTurn(runTurn(ctx, state, { ...opts, streaming: true }), opts.sessionId, opts);
}

/** Resume a parked turn: resolve its deferred (the loop's `await` unblocks) and
 *  return the *same* generator for continued iteration. Returns null when no
 *  turn is parked on `sid` (e.g. a stale resume after restart). Returns the
 *  literal `"inline"` when the park was handled by an inline driver (subagent /
 *  cron / task / background) — that driver already owns the iteration, so the
 *  caller must NOT consume a resumed generator (there is none); just treat the
 *  verdict as delivered. */
export function resumeTurn(sid: string, resume: ResumeValue, opts: { signal?: AbortSignal; onChunk?: (c: any) => void } = {}): AsyncGenerator<StreamChunk> | "inline" | null {
  const s = takeSuspended(sid);
  if (!s) return null;
  s.resolve(resume);
  if (s.inline) return "inline";
  return pipeTurn(s.gen, sid, { sessionId: sid, agentName: s.agentName, signal: opts.signal, onChunk: opts.onChunk });
}

export { runTurnSync };