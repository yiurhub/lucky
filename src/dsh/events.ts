/**
 * Wire frame → SessionEvent mapper for lucky loop.
 *
 * All model-visible content from lucky loop is appended as standard
 * SessionEvent types. The wire format (IResponseMessage from src/agents/wire.ts)
 * is frozen for SSE/pet compatibility — events are emitted in parallel (dual
 * projection), not replaced.
 *
 * Mapping rules (aligned with dsh packages/core/session/src/types.ts):
 * - turn/start/end: one per QueryEngine turn
 * - step/start/end: one per model call within a turn
 * - user/message: from prompt content (session.json history + live input)
 * - assistant/chunk: token-level deltas (text + reasoning)
 * - assistant/message: assembled message with usage
 * - tool/call: raw arguments string exactly as model produced
 * - tool/result: result content with optional error/meta
 */
import type {
  SessionEvent,
  SessionEventType,
  SessionEventMap,
} from "@deepseek-ai/dsh-session";
import type { StreamChunk, TokenUsage } from "@deepseek-ai/dsh-llm";
import type { IResponseMessage } from "@/agents/wire.js";

/** Lucky-specific wire frame types we need to map. */
interface TextFrame {
  type: "text";
  text: string;
}

interface ThinkingFrame {
  type: "thinking";
  content: string;
}

interface ToolCallFrame {
  type: "tool_start";
  name: string;
  arguments: string;
  callId: string;
}

interface ToolResultFrame {
  type: "tool_end";
  callId: string;
  result: unknown;
  error?: { name: string; code: string; message: string };
  meta?: unknown;
}

interface UsageFrame {
  type: "usage";
  input_tokens: number;
  output_tokens: number;
  cache_creation_tokens?: number;
  cache_read_tokens?: number;
}

interface FinishFrame {
  type: "finish";
  content: string;
}

interface ErrorFrame {
  type: "error";
  error: string;
}

/** Accumulated state for mapping a complete turn. */
interface TurnState {
  turn: number;
  step: number;
  chunks: number[];
  currentContent: string;
  reasoningDeltas: string[];
  pendingUsage?: TokenUsage;
}

/** Mapper state — tracks turn/step boundaries and accumulated chunks. */
interface MapperState {
  currentTurn: number | null;
  currentStep: number | null;
  turnState: TurnState | null;
  pendingToolCalls: Map<string, number>;
}

/**
 * Map one wire frame to its corresponding SessionEvent(s).
 *
 * Returns an array of event descriptors that should be appended in order.
 * Most frames map to exactly one event; some (like turn boundaries) map
 * to two (end of previous, start of next).
 *
 * The caller is responsible for calling `session.append()` with each event.
 * Surface events require opts with surfaceOp; log-only events omit opts.
 */
export function mapWireFrameToSessionEvents(
  frame: IResponseMessage,
  state: MapperState,
  prompt?: string,
): Array<{ type: SessionEventType; data: any; opts?: any }> {
  const events: Array<{ type: SessionEventType; data: any; opts?: any }> = [];
  const data = frame.data as any;

  switch (frame.type) {
    case "turn_start": {
      if (state.currentTurn !== null && state.turnState) {
        events.push({
          type: "turn/end",
          data: { turn: state.currentTurn, reason: { kind: "completed" } },
        });
      }
      const newTurn = (state.currentTurn ?? 0) + 1;
      state.currentTurn = newTurn;
      state.currentStep = 0;
      state.turnState = {
        turn: newTurn,
        step: 0,
        chunks: [],
        currentContent: "",
        reasoningDeltas: [],
      };
      events.push({
        type: "turn/start",
        data: { turn: newTurn },
      });
      if (prompt) {
        events.push({
          type: "user/message",
          data: { role: "user", content: prompt, source: { kind: "user" } },
          opts: { surfaceOp: "append", sourceEventSeqs: [] },
        });
      }
      break;
    }

    case "step_start": {
      if (!state.turnState) break;
      state.currentStep = state.turnState.step + 1;
      state.turnState.step = state.currentStep;
      events.push({
        type: "step/start",
        data: { turn: state.turnState.turn, step: state.currentStep },
      });
      break;
    }

    case "step_end": {
      if (!state.turnState || state.currentStep === null) break;
      events.push({
        type: "step/end",
        data: { turn: state.turnState.turn, step: state.currentStep },
      });
      break;
    }

    case "text": {
      const textFrame = data as TextFrame;
      if (!state.turnState) break;
      state.turnState.currentContent += textFrame.text;
      events.push({
        type: "assistant/chunk",
        data: {
          turn: state.turnState.turn,
          step: state.turnState.step,
          chunk: { type: "text-delta", text: textFrame.text, index: 0 } as StreamChunk,
        },
      });
      break;
    }

    case "thinking": {
      const thinkingFrame = data as ThinkingFrame;
      if (!state.turnState) break;
      state.turnState.reasoningDeltas.push(thinkingFrame.content);
      events.push({
        type: "assistant/chunk",
        data: {
          turn: state.turnState.turn,
          step: state.turnState.step,
          chunk: { type: "reasoning-delta", text: thinkingFrame.content, index: 0 } as StreamChunk,
        },
      });
      break;
    }

    case "tool_start": {
      const toolFrame = data as ToolCallFrame;
      if (!state.turnState) break;
      events.push({
        type: "tool/call",
        data: {
          turn: state.turnState.turn,
          step: state.turnState.step,
          callId: toolFrame.callId,
          name: toolFrame.name,
          arguments: toolFrame.arguments,
        },
      });
      break;
    }

    case "tool_end": {
      const toolResult = data as ToolResultFrame;
      if (!state.turnState) break;
      events.push({
        type: "tool/result",
        data: {
          turn: state.turnState.turn,
          step: state.turnState.step,
          message: {
            role: "tool",
            content: JSON.stringify(toolResult.result),
            tool_call_id: toolResult.callId,
          },
          error: toolResult.error,
          meta: toolResult.meta,
        },
        opts: { surfaceOp: "append", sourceEventSeqs: [] },
      });
      break;
    }

    case "usage": {
      const usageFrame = data as UsageFrame;
      if (state.turnState) {
        state.turnState.pendingUsage = {
          inputTokens: usageFrame.input_tokens,
          outputTokens: usageFrame.output_tokens,
          ...(usageFrame.cache_creation_tokens !== undefined && { cacheWriteTokens: usageFrame.cache_creation_tokens }),
          ...(usageFrame.cache_read_tokens !== undefined && { cacheReadTokens: usageFrame.cache_read_tokens }),
        } as TokenUsage;
      }
      break;
    }

    case "finish": {
      const finishFrame = data as FinishFrame;
      if (!state.turnState) break;
      const usage = state.turnState.pendingUsage;
      events.push({
        type: "assistant/message",
        data: {
          turn: state.turnState.turn,
          step: state.turnState.step,
          message: {
            role: "assistant",
            content: finishFrame.content,
            source: { kind: "model", provider: "minimax", model: "MiniMax-M2.7" },
          },
          ...(usage && { usage }),
        },
        opts: { surfaceOp: "append", sourceEventSeqs: state.turnState.chunks.length > 0 ? [...state.turnState.chunks] : [] },
      });
      break;
    }

    case "error": {
      const errorFrame = data as ErrorFrame;
      if (state.currentTurn !== null) {
        events.push({
          type: "turn/end",
          data: {
            turn: state.currentTurn,
            reason: {
              kind: "error",
              error: { message: errorFrame.error, code: "UNKNOWN" },
            },
          },
        });
        state.currentTurn = null;
        state.currentStep = null;
        state.turnState = null;
      }
      break;
    }

    case "turn_end": {
      if (state.currentTurn !== null && state.turnState) {
        events.push({
          type: "turn/end",
          data: { turn: state.currentTurn, reason: { kind: "completed" } },
        });
      }
      break;
    }

    default:
      break;
  }

  return events;
}

/**
 * Helper to append an event descriptor to a session.
 */
export function appendEventDescriptor(
  session: any,
  descriptor: { type: SessionEventType; data: any; opts?: any },
): SessionEvent {
  if (descriptor.opts) {
    return session.append(descriptor.type, descriptor.data, descriptor.opts);
  } else {
    return session.append(descriptor.type, descriptor.data);
  }
}
