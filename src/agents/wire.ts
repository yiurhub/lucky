/** AionUi aionrs wire contract — 1:1 port of the `IResponseMessage` envelope
 *  + its `data` payload shapes. This is the wire frame the agent loop yields
 *  (replacing the former `StreamChunk` union) and the shape `POST /api/v1/chat`
 *  streams to the frontend. The frontend's verbatim AionUi `transformMessage`
 *  consumes these frames directly, so this must stay field-for-field compatible
 *  with AionUi `common/adapter/ipcBridge.ts` (`IResponseMessage`) and
 *  `common/chat/chatLib.ts` (the `IMessage*` payload types `data` carries).
 *
 *  Like AionUi, the envelope is intentionally loose: `type` discriminates the
 *  frame and `data` holds a per-type payload (typed by the helper interfaces
 *  below). `msg_id` groups the chunks of one logical message; `turn_id` groups
 *  one LLM turn. Both are backend-minted. */

/** AionUi `IResponseMessage` (ipcBridge.ts:1725). Verbatim. */
export interface IResponseMessage {
  type: string;
  data: unknown;
  msg_id: string;
  turn_id?: string;
  conversation_id: string;
  created_at?: number;
  /** Backend turn anchor for fork gating; mirrors persisted
   *  `backend_turn_id`. Optional — emitted when the turn has a stable id. */
  backend_turn_id?: string;
  hidden?: boolean;
  position?: "left" | "right" | "center" | "pop";
  status?: "finish" | "pending" | "error" | "work";
  /** Replace accumulated text for the same msg_id instead of appending. */
  replace?: boolean;
}

/** AionUi `ThoughtData` (components/chat/ThoughtDisplay.tsx:12) — the sendbox
 *  "thinking" hint. Carried by `thought` frames. */
export interface ThoughtData {
  subject: string;
  description: string;
}

/** AionUi `IAskQuestion` (chatLib.ts:302) — one structured question in an `ask`
 *  / permission-recovery frame. Cross-vendor claude AskUserQuestion shape. */
export interface IAskQuestion {
  question: string;
  header?: string;
  multiSelect?: boolean;
  multi_select?: boolean;
  options: Array<{ label: string; description?: string }>;
}

/** AionUi `IConfirmation` (chatLib.ts:427) — the `permission` frame payload.
 *  `call_id` correlates the tool call awaiting a decision; `options` is the
 *  decision list the UI renders. */
export interface IConfirmation<Option = any> {
  title?: string;
  id: string;
  action?: string;
  description: string;
  call_id: string;
  /** The tool call's real arguments (AionUi approval parity — the OS window
   *  renders parameters from the correlated tool call, not the description). */
  args?: Record<string, unknown>;
  options: Array<{
    label: string;
    value: Option;
    params?: Record<string, string>;
  }>;
  /** AskUserQuestion recovery: bare questions[] — when present the UI rebuilds
   *  the question card instead of a permission card. */
  questions?: IAskQuestion[];
  /** Command type for exec confirmations (e.g. 'curl','npm','git') — used for
   *  "always allow" permission memory. */
  command_type?: string;
}

/** AionUi tool_group item status (chatLib.ts IMessageToolGroup). */
export type ToolGroupItemStatus =
  | "Executing"
  | "Success"
  | "Error"
  | "Canceled"
  | "Pending"
  | "Confirming";

/** One entry in a `tool_group` frame's `data` array (chatLib.ts IMessageToolGroup
 *  content element). The backend snapshots the full tool set on each start/end
 *  so the UI renders one coherent group, not incremental start/end pairs. */
export interface ToolGroupItem {
  call_id: string;
  description: string;
  name: string;
  render_output_as_markdown: boolean;
  result_display?:
    | string
    | { file_diff: string; file_name: string }
    | { img_url: string; relative_path: string };
  status: ToolGroupItemStatus;
  confirmationDetails?: unknown;
}

/** AionUi `IMessageThinking` content — the `thinking` frame payload (a real
 *  reasoning message, distinct from the sendbox `thought` hint). */
export interface ThinkingData {
  content: string;
  subject?: string;
  duration?: number;
  duration_ms?: number;
  status: "thinking" | "done";
}

/** AionUi `IMessagePlan` entries (PlanUpdate, acpTypes.ts:159) — the `plan`
 *  frame payload's entry shape. */
export interface PlanEntry {
  content: string;
  status: "pending" | "in_progress" | "completed";
  priority?: "low" | "medium" | "high";
}

/** AionUi `AcpTerminalOutputContent` (chatLib.ts:330) — the
 *  `acp_terminal_output` frame payload. */
export interface AcpTerminalOutputContent {
  terminal_id: string;
  command: string;
  output: string;
  truncated: boolean;
  exit_status?: { exit_code?: number | null; signaled?: boolean } | null;
}

/** `finish` frame payload — turn-end token usage (AionUi reads
 *  `input_tokens`/`output_tokens` off the finish frame's data). */
export interface FinishUsage {
  input_tokens?: number;
  output_tokens?: number;
}

/** `tips` frame payload (chatLib.ts IMessageTips content). */
export interface TipsData {
  content: string;
  type: "error" | "info" | "success" | "warning";
  code?: string;
  params?: Record<string, unknown>;
}

/** `agent_status` frame payload (chatLib.ts IMessageAgentStatus content). */
export interface AgentStatusData {
  backend: string;
  status: "connecting" | "connected" | "authenticated" | "session_active" | "error";
  agent_name?: string;
  session_id?: string;
  is_connected?: boolean;
  has_active_session?: boolean;
}

/** `content`/`text` frame payload. AionUi accepts a bare string or an object
 *  with `content`; the teammate fields carry subagent peer identity (the
 *  AionUi teammate convention — no separate `agent` envelope field). */
export type ContentData =
  | string
  | {
      content: string;
      replace?: boolean;
      teammateMessage?: boolean;
      senderName?: string;
      senderAgentType?: string;
      senderConversationId?: string;
    };
