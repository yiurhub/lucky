/** Public InvokeOptions + ApprovalEntry + StreamChunk — the wire shape the
 *  home / SSE consumer / TUI adapter reads. External callers (api routes,
 *  TUI, subagent tool) keep importing these via `@/agents/index.js`. */
import type { AgentMode } from "../core/state.js";

export interface InvokeOptions {
  sessionId: string;
  streaming?: boolean;
  unattended?: boolean;
  /** Re-entrant invoke: a nested `subagent` call that runs inside its
   *  CALLER's graph on the SAME session. The caller's run already owns the
   *  per-thread inflight gate, so a re-entrant invoke neither aborts the
   *  prior entry nor sets/clears its own — otherwise the sub-tool would tear
   *  down its own parent mid-turn. The caller's `signal` still governs abort. */
  reentrant?: boolean;
  /** Background (cron/task continuation) invoke: acquire the per-thread gate
   *  GENTLY — wait for any live user run to drain instead of aborting it.
   *  Without this a continuation firing the instant a result lands can race a
   *  just-submitted user turn and abort it via acquireRun's abort-previous. */
  gentle?: boolean;
  /** Interactive approval mode (TUI only — cron/task always run unattended).
   *  Threads into `configurable.mode`, read by callModel's approval gate and
   *  bindTools filter. Defaults to "default". */
  mode?: AgentMode;
  resume?: { behavior?: "allow" | "deny"; option?: "accept-once" | "accept-session" | "reject"; destination?: "userSettings" | "projectSettings" | "localSettings" | "session"; feedback?: string; selected?: number; custom?: string; answers?: Record<string, string> };
  task?: { name: string; description: string };
  tools?: Array<{ type: string; function?: any; name?: string; description?: string; input_schema?: any }>;
  system?: string;
  /** Per-call abort signal. Plumbed into the LLM client (so a client
   *  disconnect tears down the underlying fetch) and into the compiled
   *  graph's `for await` loop (so we stop yielding chunks). Combined
   *  with the per-thread `inflight` gate in `runMessage`, this is
   *  how a slow provider — or a renderer that navigated away — stops
   *  consuming the event loop. */
  signal?: AbortSignal;
  /** Continue generating the last assistant message instead of starting a new
   *  turn: no new HumanMessage is appended - the loop re-enters with the
   *  existing checkpoint state (whose last message is the assistant to
   *  extend). `message`/`content` are ignored when set. */
  continue?: boolean;
  /** Name of the current agent (registry key). `"main"` for the top-level
   *  user session; the `subagent` tool sets it on recursive spawns so
   *  cycle detection can walk the parent chain. */
  agentName?: string;
  /** Multimodal content blocks (text + image_url + input_audio + file + ...).
   *  When provided, takes precedence over the string `message` for the
   *  constructed HumanMessage. Each block is forwarded as-is to the LLM. */
  content?: any[];
  /** Active TTS preset — passed through to the TTS engine so the
   *  voice / speed / volume / provider-specific extras match the
   *  renderer's selection. The renderer is the source of truth
   *  for these preferences. */
  tts?: { provider: string; voice: string; speed: number; volume: number; pitch: number; extras?: Record<string, unknown> };
  /** Stream hook used by the subagent tool to forward tagged peer
   *  chunks back to the home SSE consumer. Only meaningful when the
   *  call is initiated from inside the subagent dispatch loop —
   *  the home user-facing chat route leaves it undefined and reads
   *  chunks directly from the generator. */
  onChunk?: (chunk: StreamChunk) => void;
  /** Pinned working directory for every file/shell tool this invoke runs.
   *  Set by `subagent` when `isolation:"worktree"` (and fork) so an isolated
   *  sub-agent's bash/read/write/glob/grep default to its own checkout while
   *  leaving the parent's tree untouched. Absent on normal turns → tools fall
   *  back to `process.cwd()` as before. */
  cwd?: string;
  /** Per-session model override ("provider/modelId"). When set, the engine
   *  creates session-specific LLM clients instead of using the default.
   *  Empty/undefined → use session model (if set) or config primary. */
  modelId?: string;
  /** Handle parks inline (subagent / cron / task / background): surface the
   *  approval via `approval:pending` and keep the driver's generator alive
   *  until the user decides (CC sync-sub-agent approval-bubbling). When unset,
   *  a park emits a stream `interrupt` and the caller resumes via a new
   *  request. */
  inlineParks?: boolean;
  /** Hermes `max_iterations` parity — the turn's iteration cap. Parent
   *  defaults to 500, subagent to 50. */
  maxIterations?: number;
}

/** One entry in an `interrupt` chunk's approvals list. `args` is opaque (the
 *  window pretty-prints it); `diff` is a precomputed unified-diff preview for
 *  mutating file tools; `canAlwaysAllow` gates the "don't ask again" option. */
export type ApprovalEntry = {
  toolCallId: string;
  toolName: string;
  args: any;
  riskLevel: string;
  reason: string;
  diff?: string;
  canAlwaysAllow?: boolean;
  /** ACP permission options (allow_once / allow_always / reject_once /
   *  reject_always …) — forwarded so the ACP permission card renders the
   *  agent's own option list instead of the generic allow/deny. Native lucky
   *  approvals leave this unset. */
  options?: Array<{ optionId: string; name: string; kind: string }>;
};

export type StreamChunk =
  | string
  | { type: "token"; content: string; agent?: string }
  | { type: "thinking"; content: string; agent?: string }
  | { type: "thinking_start"; agent?: string }
  | { type: "message_start"; agent?: string; id?: string }
  | { type: "user_message"; agent?: string; id: string }
  | { type: "tool_start"; name: string; toolCallId: string; input: any; argsText?: string; kind?: string; title?: string; description?: string; content?: unknown; rawOutput?: unknown; agent?: string }
  | { type: "tool_end"; name: string; toolCallId?: string; output: string; kind?: string; title?: string; description?: string; content?: unknown; rawOutput?: unknown; agent?: string }
  | { type: "interrupt"; approvals: ApprovalEntry[]; agent?: string }
  | { type: "phase"; phase: string; agent?: string }
  | { type: "progress"; ratio: number; agent?: string }
  | { type: "fallback"; from: string; to: string; error?: string; agent?: string }
  | { type: "retry"; attempt: number; max: number; delayMs: number; error: string; agent?: string }
  | { type: "error"; errors: Array<{ node: string; message: string; timestamp: number }>; agent?: string }
  | { type: "usage"; used: number; size: number; cost?: { currency: string; amount: number } | null; agent?: string }
  | { type: "tombstone"; id?: string; agent?: string };