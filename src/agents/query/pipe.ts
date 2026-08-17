/** Stream pipe + resume (the lifecycle glue). */
import { randomUUID } from "crypto";
import { registerSuspended, takeSuspended } from "./suspended.js";
import { runTurn, runTurnSync } from "./turn.js";
import type { LoopContext, ParkSignal, ResumeValue, TurnOptions } from "./types.js";
import type { AgentStateType } from "../core/state.js";
import type { StreamChunk } from "../coordinator/types.js";
import type { IResponseMessage, IConfirmation, TipsData } from "../wire.js";
import { dshTurnStart, dshSinkChunk, dshTurnEnd } from "@/dsh/events.js";
import { raceApproval, raceAsk, dshSubmitApproval, dshSubmitAsk } from "@/dsh/interaction.js";
import logger from "@/utils/logger.js";

const log = logger("pipe");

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
  const turnId = randomUUID();
  const turnMsgId = randomUUID();

  // Emit start frame first
  const startFrame: IResponseMessage = {
    type: "start",
    data: {},
    msg_id: turnMsgId,
    turn_id: turnId,
    conversation_id: sid,
  };

  return (async function* () {
    yield startFrame as StreamChunk;
    dshTurnStart(sid, turnId);

    while (true) {
      const { value, done } = await gen.next();
      if (done) {
        dshTurnEnd(sid, { kind: "completed" });
        return value as AgentStateType;
      }
      if (value && (value as ParkSignal).__park) {
        const sig = value as ParkSignal;
        if (opts.inlineParks) {
          emitApprovalPending(sid, opts.agentName, sig.approvals);
          registerSuspended(sid, { gen, resolve: sig.resolve, agentName: opts.agentName, inline: true });
          const timer = setTimeout(() => sig.resolve(undefined), INLINE_PARK_TIMEOUT_MS);
          try {
            // Race the OS popup (sig.promise) against dsh interaction.
            const isAsk = sig.approvals.length === 1 && sig.approvals[0]?.toolName === "ask";
            if (isAsk && sig.approvals[0]?.args?.questions) {
              const questions = sig.approvals[0].args.questions;
              const { promise } = raceAsk(sid, questions, sig.promise);
              const result = await promise;
              if (result !== undefined) sig.resolve(result);
            } else if (sig.approvals.length > 0) {
              const { promise } = raceApproval(sid, sig.approvals[0], sig.promise);
              const result = await promise;
              if (result !== undefined) sig.resolve(result);
            } else {
              await sig.promise;
            }
          } finally { clearTimeout(timer); }
          continue;
        }
        registerSuspended(sid, { gen, resolve: sig.resolve, agentName: opts.agentName });

        // Fire-and-forget dsh submission for non-inline parks.
        // dsh UI renders the approval/ask; actual resume comes via the OS window
        // (or a future dsh→lucky callback). Submission failures are logged but ignored.
        const isAsk = sig.approvals.length === 1 && sig.approvals[0]?.toolName === "ask";
        if (isAsk && sig.approvals[0]?.args?.questions) {
          const questions = sig.approvals[0].args.questions;
          // Non-blocking: don't await, let dsh handle the UI in the background
          void dshSubmitAsk(sid, questions, new AbortController().signal).catch((err) => {
            log.warn({ err: err?.message, sid }, "dsh ask submission failed (non-inline)");
          });
        } else if (sig.approvals.length > 0) {
          // Non-blocking: don't await, let dsh handle the UI in the background
          void dshSubmitApproval(sid, sig.approvals[0], new AbortController().signal).catch((err) => {
            log.warn({ err: err?.message, sid }, "dsh approval submission failed (non-inline)");
          });
        }

        // Convert ParkSignal to permission or ask frame
        let parkFrame: IResponseMessage;
        if (isAsk) {
          const questions = sig.approvals[0]?.args?.questions ?? [];
          parkFrame = {
            type: "ask",
            data: { session_id: sid, request_id: sig.approvals[0]?.toolCallId ?? "", questions },
            msg_id: turnMsgId,
            turn_id: turnId,
            conversation_id: sid,
          };
        } else {
          const firstApproval = sig.approvals[0];
          const confirmation: IConfirmation = {
            // Confirmation shape: title = "{action} wants to use: …"
            // style heading; action = the tool name. The tool's real args
            // ride on `args` so the OS window renders parameters.
            title: `${firstApproval?.toolName ?? "Tool"} wants to run`,
            action: firstApproval?.toolName ?? "",
            id: firstApproval?.toolCallId ?? "",
            call_id: firstApproval?.toolCallId ?? "",
            description: firstApproval?.reason ?? "",
            args: firstApproval?.args,
            options: [
              { label: "Allow", value: "allow" },
              { label: "Deny", value: "deny" },
            ],
          };
          parkFrame = {
            type: "permission",
            data: confirmation,
            msg_id: turnMsgId,
            turn_id: turnId,
            conversation_id: sid,
          };
        }
        opts.onChunk?.(parkFrame as StreamChunk);
        dshSinkChunk(sid, parkFrame as IResponseMessage);
        yield parkFrame as StreamChunk;
        dshTurnEnd(sid, { kind: "blocked" });
        return;
      }
      // Stamp turn_id on every frame
      const chunk = value as IResponseMessage;
      chunk.turn_id = turnId;
      opts.onChunk?.(chunk as StreamChunk);
      dshSinkChunk(sid, chunk);
      yield chunk as StreamChunk;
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