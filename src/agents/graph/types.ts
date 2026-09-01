/** Shared message-shape helpers used by every graph submodule. Single home
 *  for the role/type resolver + the lc-serialised message rebuilder, so
 *  approval/sanitize/trim/compact all read the same shape contract. */
import type { BaseMessage } from '@langchain/core/messages';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';

/** Resolve a message's role from either LangChain's _getType() or the
 *  lc-serialised shape (lc=1 / type="constructor" / id=["...","XMessage"]). */
export function getMsgType(m: any): string | undefined {
  const type = m._getType?.();
  if (type) return type;
  if (m.lc === 1 && m.type === 'constructor' && Array.isArray(m.id)) {
    const cls = m.id[m.id.length - 1];
    if (cls === 'SystemMessage') return 'system';
    if (cls === 'HumanMessage') return 'human';
    if (cls === 'AIMessage' || cls === 'AIMessageChunk') return 'ai';
    if (cls === 'ToolMessage') return 'tool';
  }
  return undefined;
}

export function rebuildMessage(m: any): BaseMessage | null {
  const type = getMsgType(m);
  if (m._getType?.()) return m;
  // Drop empty objects {} — these are LangGraph RemoveMessage sentinels that
  // serialised without an id. Returning null tells the caller to skip the
  // entry entirely. Previously this branch returned a fake HumanMessage
  // with empty content, which persisted in the checkpoint and crashed the
  // next LLM call with "Received: {}".
  if (!type || (!m.kwargs && !m.content && !m.lc)) return null;
  const k = m.kwargs ?? {};
  const content = k.content ?? m.content ?? '';
  const msgId = k.id;
  const additional = k.additional_kwargs ?? m.additional_kwargs ?? {};
  const metadata = k.response_metadata ?? m.response_metadata ?? {};
  switch (type) {
    case 'system':
      return new SystemMessage({ content, additional_kwargs: additional, response_metadata: metadata, id: msgId });
    case 'human':
      return new HumanMessage({ content, additional_kwargs: additional, response_metadata: metadata, id: msgId });
    case 'ai':
      return new AIMessage({
        content,
        additional_kwargs: additional,
        response_metadata: metadata,
        id: msgId,
        tool_calls: k.tool_calls ?? m.tool_calls,
        usage_metadata: k.usage_metadata ?? m.usage_metadata,
      });
    case 'tool':
      return new ToolMessage({
        content,
        additional_kwargs: additional,
        response_metadata: metadata,
        id: msgId,
        tool_call_id: k.tool_call_id ?? m.tool_call_id ?? '',
      });
    default:
      return null;
  }
}

export function extractText(content: any): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    {return content
      .filter((b: any) => b.type === 'text')
      .map((b: any) => b.text)
      .join('');}
  return String(content || '');
}
