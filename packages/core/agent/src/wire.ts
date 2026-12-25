/** Chat wire contract — the `IResponseMessage` envelope + its `data` payload
 *  shapes. This is the wire frame the agent loop yields (replacing the former
 *  `StreamChunk` union) and the shape `chat.send` relays to the frontend over
 *  the event socket. The frontend's `transformMessage` consumes these frames directly,
 *  so this must stay field-for-field compatible with the frontend's
 *  `IResponseMessage` and `IMessage*` payload types `data` carries.
 *
 *  The envelope is intentionally loose: `type` discriminates the frame and
 *  `data` holds a per-type payload (typed by the helper interfaces below).
 *  `msg_id` groups the chunks of one logical message; `turn_id` groups one
 *  LLM turn. Both are backend-minted. */

/** Frontend `IResponseMessage` — the verbatim wire envelope. */
export interface IResponseMessage {
  type: string
  data: unknown
  msg_id: string
  turn_id?: string
  conversation_id: string
  created_at?: number
  /** Backend turn anchor for fork gating; mirrors persisted
   *  `backend_turn_id`. Optional — emitted when the turn has a stable id. */
  backend_turn_id?: string
  hidden?: boolean
  position?: 'left' | 'right' | 'center' | 'pop'
  status?: 'finish' | 'pending' | 'error' | 'work'
  /** Replace accumulated text for the same msg_id instead of appending. */
  replace?: boolean
}

/** ThoughtData — the sendbox "thinking" hint. Carried by `thought` frames. */
export interface ThoughtData {
  subject: string
  description: string
}

/** IAskQuestion — one structured question in an `ask` / permission-recovery frame.
 *  Cross-vendor Claude AskUserQuestion shape. */
export interface IAskQuestion {
  question: string
  header?: string
  multiSelect?: boolean
  multi_select?: boolean
  options: Array<{ label: string; description?: string }>
}

/** IConfirmation — the `permission` frame payload. `call_id` correlates the
 *  tool call awaiting a decision; `options` is the decision list the UI renders. */
export interface IConfirmation<Option = unknown> {
  title?: string
  id: string
  action?: string
  description: string
  call_id: string
  /** The tool call's real arguments (the OS window renders parameters from the
   *  correlated tool call, not the description). */
  args?: Record<string, unknown>
  options: Array<{
    label: string
    value: Option
    params?: Record<string, string>
  }>
  /** AskUserQuestion recovery: bare questions[] — when present the UI rebuilds
   *  the question card instead of a permission card. */
  questions?: IAskQuestion[]
  /** Command type for exec confirmations (e.g. 'curl','npm','git') — used for
   *  "always allow" permission memory. */
  command_type?: string
}

/** Tool_group item status. */
export type ToolGroupItemStatus = 'Executing' | 'Success' | 'Error' | 'Canceled' | 'Pending' | 'Confirming'

/** One entry in a `tool_group` frame's `data` array. The backend snapshots the
 *  full tool set on each start/end so the UI renders one coherent group, not
 *  incremental start/end pairs. */
export interface ToolGroupItem {
  call_id: string
  description: string
  name: string
  render_output_as_markdown: boolean
  result_display?: string | { file_diff: string; file_name: string } | { img_url: string; relative_path: string }
  status: ToolGroupItemStatus
  confirmationDetails?: unknown
}

/** IMessageThinking content — the `thinking` frame payload (a real reasoning
 *  message, distinct from the sendbox `thought` hint). */
export interface ThinkingData {
  content: string
  subject?: string
  duration?: number
  duration_ms?: number
  status: 'thinking' | 'done'
}

/** IMessagePlan entries — the `plan` frame payload's entry shape. */
export interface PlanEntry {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  priority?: 'low' | 'medium' | 'high'
}

/** AcpTerminalOutputContent — the `acp_terminal_output` frame payload. */
export interface AcpTerminalOutputContent {
  terminal_id: string
  command: string
  output: string
  truncated: boolean
  exit_status?: { exit_code?: number | null; signaled?: boolean } | null
}

/** `finish` frame payload — turn-end token usage (the frontend reads
 *  `input_tokens`/`output_tokens` off the finish frame's data; the dsh
 *  projection additionally reads the cache split + reasoning when the
 *  provider reported them). */
export interface FinishUsage {
  input_tokens?: number
  output_tokens?: number
  cache_read_tokens?: number
  cache_write_tokens?: number
  reasoning_tokens?: number
}

/** `tips` frame payload. */
export interface TipsData {
  content: string
  type: 'error' | 'info' | 'success' | 'warning'
  code?: string
  params?: Record<string, unknown>
}

/** `agent_status` frame payload. */
export interface AgentStatusData {
  backend: string
  status: 'connecting' | 'connected' | 'authenticated' | 'session_active' | 'error'
  agent_name?: string
  session_id?: string
  is_connected?: boolean
  has_active_session?: boolean
}

/** `content`/`text` frame payload. The frontend accepts a bare string or an
 *  object with `content`; the teammate fields carry subagent peer identity (the
 *  teammate convention — no separate `agent` envelope field). */
export type ContentData =
  | string
  | {
    content: string
    replace?: boolean
    teammateMessage?: boolean
    senderName?: string
    senderAgentType?: string
    senderConversationId?: string
  }

/** Prose of one `content` frame's data. A settled dsh assistant message is a
 *  block list (`kind`/`type` text | reasoning | image | tool-call | other) and
 *  a part-shaped frame may hand that list through verbatim: only a text block
 *  is reply text, so reasoning never leaks into a chat's visible answer. */
export function frameText(data: unknown): string {
  if (typeof data === 'string') return data
  if (!data || typeof data !== 'object') return ''
  const o = data as { content?: unknown; parts?: unknown; text?: unknown; kind?: unknown; type?: unknown }
  if (typeof o.content === 'string') return o.content
  if (typeof o.text === 'string') return (o.kind ?? o.type) === 'reasoning' ? '' : o.text
  const blocks = Array.isArray(o.parts) ? o.parts : Array.isArray(o.content) ? o.content : null
  if (blocks === null) return ''
  let text = ''
  for (const block of blocks) {
    if (typeof block === 'string') {
      text += block
      continue
    }
    if (!block || typeof block !== 'object') continue
    const b = block as { kind?: unknown; type?: unknown; text?: unknown; content?: unknown }
    const kind = typeof b.kind === 'string' ? b.kind : typeof b.type === 'string' ? b.type : ''
    if (kind !== '' && kind !== 'text') continue
    if (typeof b.text === 'string') text += b.text
    else if (typeof b.content === 'string') text += b.content
  }
  return text
}
