/** Stream pipe + resume (the lifecycle glue). */
import { registerSuspended, takeSuspended } from "./suspended.js";
import { runTurn, runTurnSync } from "./turn.js";
import type { LoopContext, ParkSignal, ResumeValue, TurnOptions } from "./types.js";
import type { AgentStateType } from "../core/state.js";
import type { StreamChunk } from "../coordinator/types.js";

/** Strip `ParkSignal` yields from the loop generator: on park, register the
 *  suspended turn and emit the client-facing interrupt, then end this
 *  response (the generator stays alive, suspended at its `await`, held in
 *  `suspended`). Forwards every chunk through `onChunk` (subagent peer
 *  forwarding) and tags with `agentName`. */
function pipeTurn(gen: AsyncGenerator<StreamChunk | ParkSignal, AgentStateType>, sid: string, opts: TurnOptions): AsyncGenerator<StreamChunk, AgentStateType | void> {
  const tag = (c: StreamChunk): StreamChunk => opts.agentName ? ({ ...(c as any), agent: opts.agentName } as StreamChunk) : c;
  return (async function* () {
    while (true) {
      const { value, done } = await gen.next();
      if (done) return value as AgentStateType;
      if (value && (value as ParkSignal).__park) {
        const sig = value as ParkSignal;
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
 *  turn is parked on `sid` (e.g. a stale resume after restart). */
export function resumeTurn(sid: string, resume: ResumeValue, opts: { signal?: AbortSignal; onChunk?: (c: any) => void } = {}): AsyncGenerator<StreamChunk> | null {
  const s = takeSuspended(sid);
  if (!s) return null;
  s.resolve(resume);
  return pipeTurn(s.gen, sid, { sessionId: sid, agentName: s.agentName, signal: opts.signal, onChunk: opts.onChunk });
}

export { runTurnSync };