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
import type { ToolGroupItem } from "../wire.js";

export interface LoopContext {
  llmStream: any;
  llmNostream: any;
  transport: ProviderTransport;
  contextWindow: number;
  maxTokens: number;
}

/** Why a turn ended — surfaces on the stream/state so the SSE/TUI can render
 *  the right terminal surface instead of inferring from `phase:"done"` +
 *  `errors`. Hermes `run_conversation` exit-reason / CC query return reason
 *  parity. */
export type TerminalReason =
  | "completed"
  | "aborted_streaming"   // user aborted mid-LLM-stream
  | "aborted_tools"       // user aborted between tools / mid-tool
  | "budget_exhausted"    // iteration budget hit (max_iterations)
  | "max_turns"           // optional turn cap reached
  | "model_error"         // non-retryable, non-fallback terminal error
  | "prompt_too_long";    // context overflow that compaction couldn't fix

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
  /** Handle parks inline (subagent / cron / task / background): surface the
   *  approval via `approval:pending` and keep THIS generator alive until the
   *  user decides, instead of emitting a stream `interrupt` and ending the
   *  response. CC sync-sub-agent approval-bubbling parity. */
  inlineParks?: boolean;
  /** Hermes `max_iterations` parity — the turn's iteration cap. Parent
   *  defaults to 500, subagent to 50 (PARENT/SUBAGENT_MAX_ITERATIONS). The
   *  loop grants one grace iteration past the cap before exiting with the
   *  `budget_exhausted` terminal reason. */
  maxIterations?: number;
  /** Initial loop signature from `resolveLoopContext` — the composite of
   *  model + resolved effort + provider endpoint/auth/maxTokens at turn start.
   *  The loop tracks `activeSig` and hands it to `refreshCtx` each iteration. */
  modelSig?: string;
  /** CC per-iteration model/effort/provider resolution parity (claude.ts:1277
   *  "mid-conversation model switching") + Hermes switch_model parity. Called
   *  at the top of each loop iteration with the current signature; returns a
   *  fresh {ctx, modelId, sig} when config changed the model/effort/provider
   *  mid-turn, null when unchanged. The turn loop swaps activeCtx/activeModel/
   *  activeSig immediately so the next LLM call uses the new settings — no need
   *  to wait for the next turn. */
  refreshCtx?: (currentSig: string) => Promise<{ ctx: LoopContext; modelId: string; sig: string } | null>;
  /** Per-turn tool state accumulator for tool_group snapshots. Populated by
   *  runTurn, threaded to callModelStream so tool_start emits updated snapshots. */
  toolState?: Map<string, ToolGroupItem>;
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
 *  client-facing `{type:"interrupt"}`, then parks the generator. In
 *  `inlineParks` mode pipeTurn keeps the generator alive instead: it surfaces
 *  the approval via the bus (`approval:pending`), registers the turn with
 *  `inline: true`, and `await`s `promise` so the SAME generator continues in
 *  place when the user decides (CC sync-sub-agent approval bubbling). */
export interface ParkSignal {
  __park: true;
  resolve: (v: ResumeValue | undefined) => void;
  /** The deferred the driver waits on when handling the park inline. */
  promise: Promise<ResumeValue | undefined>;
  approvals: ApprovalEntry[];
}

export interface Suspended {
  gen: AsyncGenerator<StreamChunk | ParkSignal, AgentStateType>;
  resolve: (v: ResumeValue | undefined) => void;
  agentName?: string;
  /** True when the park is handled by a driver that awaits `promise` itself
   *  (subagent / cron / task / background). `resumeTurn` then only resolves
   *  the deferred — it must NOT return a resumed generator, because that
   *  consumer already owns the iteration and would double-drive it. */
  inline?: boolean;
}