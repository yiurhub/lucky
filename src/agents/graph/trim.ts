/** Per-message tool-output trimming. Tool results (file dumps, command
 *  output, grep matches) are the dominant context-growth vector; the
 *  loop truncates them after each turn so context stays bounded. */
import type { BaseMessage } from '@langchain/core/messages';
import { countTokens } from '@/utils/token/count.js';

/** Trim each tool-output block's content to `trimChars` characters. Head +
 *  tail kept (line-boundary aware when possible), middle dropped. */
export function trimToolOutputs(msgs: BaseMessage[], trimChars: number): BaseMessage[] {
  return msgs.map((m: any) => {
    if (getMsgTypeLocal(m) !== 'tool') return m;
    const c = m.content;
    if (typeof c !== 'string' || c.length <= trimChars) return m;
    const head = c.slice(0, trimChars / 2);
    const tail = c.slice(-trimChars / 2);
    const cloned = new m.constructor({
      ...m,
      content: `${head}\n... [trimmed ${c.length - trimChars} chars] ...\n${tail}`,
    });
    return cloned;
  });
}

function getMsgTypeLocal(m: any): string | undefined {
  const t = m._getType?.();
  if (t) return t;
  if (m.lc === 1 && m.type === 'constructor' && Array.isArray(m.id)) return m.id[m.id.length - 1];
  return undefined;
}

/** Render a one-line summary of a tool call + result, used to keep a
 *  compact audit trail when the full result was trimmed. */
export function summarizeToolResult(toolName: string, args: Record<string, unknown>, content: string): string {
  const head = content.length > 200 ? content.slice(0, 200) + '...' : content;
  return `${toolName}(${JSON.stringify(args).slice(0, 80)}) → ${head.replace(/\s+/g, ' ').slice(0, 200)}`;
}

/** Truncate a JSON-serialized tool-call args blob to `headChars`, keeping
 *  it parseable when possible (cuts trailing chars after a comma). */
export function truncateToolCallArgsJson(args: string, headChars = 200): string {
  if (args.length <= headChars) return args;
  const cut = args.slice(0, headChars);
  const lastComma = cut.lastIndexOf(',');
  return (lastComma > 0 ? cut.slice(0, lastComma) : cut) + '...}';
}

/** Cheap stable hash for tool-call fingerprinting (cycle detection). */
export function simpleHash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (h * 33) ^ s.charCodeAt(i);
  return (h >>> 0).toString(36);
}

/** Cap a string by token budget. Used when truncating a tool result whose
 *  character count doesn't reflect its true cost (BPE-friendly vs raw chars). */
export function capByTokens(text: string, maxTokens: number, tokenEstimate: (text: string) => number): string {
  if (tokenEstimate(text) <= maxTokens) return text;
  // Binary-search the cut-point.
  let lo = 0,
    hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tokenEstimate(text.slice(0, mid)) <= maxTokens) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo) + '...';
}
