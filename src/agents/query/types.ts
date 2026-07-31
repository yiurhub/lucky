/** Public types the loop exposes to its callers (`coordinator/run.ts`).
 *  `LoopContext` carries the two LLM clients + per-model budget; `TurnOptions`
 *  carries the per-call knobs (mode, agentName, cwd, extra passthrough tools,
 *  signal, chunk side-channel). */
import type { StructuredTool } from "@langchain/core/tools";
import type { ProviderTransport } from "../transports/index.js";
import type { ApprovalEntry } from "../coordinator/types.js";
import type { AgentMode, AgentStateType } from "../core/state.js";
import type { PermissionOption, PermissionUpdateDestination } from "../../utils/permissions/types.js";
import type { StreamChunk } from "../coordinator/types.js";

export interface LoopContext {
  llmStream: any;
  llmNostream: any;
  transport: ProviderTransport;
  contextWindow: number;
  maxTokens: number;
}

export interface TurnOptions {
  sessionId: string;
  unattended?: boolean;
  mode?: AgentMode;
  agentName?: string;
  cwd?: string;
  extraTools?: StructuredTool[];
  /** Side-channel for chunks the home SSE consumer never sees as `StreamChunk`
   *  (`retry`, `progress`) plus the subagent peer-forward path. Home chat
   *  leaves it unset and reads chunks straight off the generator. */
  onChunk?: (c: any) => void;
  signal?: AbortSignal;
  compactPrompt?: string;
  streaming?: boolean;
  /** Per-session model override ("provider/modelId"). When set, the engine
   *  creates session-specific LLM clients instead of using the default
   *  LoopContext. Empty/undefined → use the default model. */
  modelId?: string;
}

/** Value a parked turn is resumed with. Approval sites read `behavior`; the
 *  ask site reads `answers`. Carries the union so one deferred type serves
 *  every park site — each site reads only the field it cares about. */
export type ResumeValue = {
  behavior?: "allow" | "deny";
  option?: PermissionOption;
  destination?: PermissionUpdateDestination;
  feedback?: string;
  selected?: number;
  custom?: string;
  answers?: Record<string, string>;
};

/** Internal yield — never reaches the client. `pipeTurn` intercepts it,
 *  registers `{gen, resolve}` so `resumeTurn` can find it, emits the
 *  client-facing `{type:"interrupt"}`, then parks the generator. */
export interface ParkSignal {
  __park: true;
  resolve: (v: ResumeValue | undefined) => void;
  approvals: ApprovalEntry[];
}

export interface Suspended {
  gen: AsyncGenerator<StreamChunk | ParkSignal, AgentStateType>;
  resolve: (v: ResumeValue | undefined) => void;
  agentName?: string;
}