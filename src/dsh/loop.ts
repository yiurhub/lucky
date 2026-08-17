/**
 * Lucky loop dual-write integration with dsh.
 *
 * Minimal prototype demonstrating:
 * - Wire frames → SessionEvent mapping
 * - Dual projection (SSE + dsh persistence)
 * - dsh session/agent registration
 *
 * Full Agent interface with Inbox integration deferred to follow-up.
 */
import type { Session, SessionId } from "@deepseek-ai/dsh-session";
import type { Context } from "@deepseek-ai/cordis";
import type { IResponseMessage } from "@/agents/wire.js";
import { QueryEngine } from "@/agents/coordinator/engine.js";
import type { AgentStateType } from "@/agents/core/state.js";
import type { InvokeOptions } from "@/agents/coordinator/types.js";
import { mapWireFrameToSessionEvents, appendEventDescriptor } from "./events.js";
import { getDshContext } from "./host.js";
import logger from "@/utils/logger.js";

const log = logger("dsh:loop");

/** Cache of LuckyAgent instances per sessionId. */
const agentCache = new Map<string, LuckyAgent>();

/** Minimal Lucky agent prototype for dual-write demo. */
class LuckyAgent {
  readonly id: SessionId;
  readonly session: Session;
  readonly ctx: Context;
  private readonly engine: QueryEngine;

  constructor(
    sessionId: SessionId,
    session: Session,
    ctx: Context,
    engine: QueryEngine,
  ) {
    this.id = sessionId;
    this.session = session;
    this.ctx = ctx;
    this.engine = engine;
  }

  /**
   * Drive one turn with dual-write.
   * Core integration: each wire frame maps to SessionEvent.
   */
  async drive(prompt: string): Promise<void> {
    try {
      // Prepare initial state
      const initialState: Partial<AgentStateType> = {
        sessionId: this.id,
        personaId: "lucky",
        messages: [],
        phase: "init",
        taskContext: null,
        pendingApprovals: [],
        subagentDepth: 0,
        errors: [],
        metadata: {},
      };

      // Create async generator for streaming
      const stream = await this.engine.stream(
        initialState as AgentStateType,
        this.id,
        false,
        {} as InvokeOptions,
      );

      // Mapper state for turn/step tracking
      const mapperState = {
        currentTurn: null,
        currentStep: null,
        turnState: null,
        pendingToolCalls: new Map(),
      } as any;

      // Dual-write: each wire frame maps to SessionEvent
      for await (const chunk of stream) {
        const frame = chunk as IResponseMessage;

        // Map wire frame to SessionEvent(s)
        const events = mapWireFrameToSessionEvents(frame, mapperState, prompt);

        // Append each event to the dsh session
        for (const descriptor of events) {
          appendEventDescriptor(this.session, descriptor);
        }
      }
    } catch (err) {
      log.error({ err, sessionId: this.id }, "turn drive failed");
    }
  }
}

/**
 * Ensure a LuckyAgent exists for the given sessionId.
 * Creates dsh session and registers agent.
 */
export async function ensureLuckyAgent(sessionId: string, options: { cwd?: string } = {}): Promise<LuckyAgent> {
  // Check cache first
  const cached = agentCache.get(sessionId);
  if (cached) {
    return cached;
  }

  // Get dsh context
  const ctx = await getDshContext();

  // Prepare session via dsh's session store
  const brandedSessionId = sessionId as SessionId;
  const sessionPrep = (ctx as any).sessions?.prepare?.(brandedSessionId, {
    meta: {
      cwd: options.cwd,
      createdAt: Date.now(),
    },
  });

  if (!sessionPrep?.session) {
    throw new Error("failed to prepare session via dsh");
  }

  const session = sessionPrep.session;

  // Create QueryEngine for this session
  const engine = new QueryEngine({ id: sessionId });

  // Create LuckyAgent
  const agent = new LuckyAgent(brandedSessionId, session, ctx, engine);

  // Cache the agent
  agentCache.set(sessionId, agent);

  log.info({ sessionId }, "lucky agent registered with dsh");

  return agent;
}

/** Get an existing LuckyAgent by sessionId. */
export function getLuckyAgent(sessionId: string): LuckyAgent | undefined {
  return agentCache.get(sessionId);
}

/** Remove an agent from cache. */
export function removeLuckyAgent(sessionId: string): void {
  agentCache.delete(sessionId);
}

/** Export types for external use. */
export type { LuckyAgent };
