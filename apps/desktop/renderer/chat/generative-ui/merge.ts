// Merge a new gu chunk into an existing `parts` array.
//
// LangSmith `UIMessage` server push shape (paraphrased from
// @langchain/langgraph-sdk@1.9.25/types.d.ts):
//   push(message, { merge?: boolean })
//   merge:true  →  patches existing entry with the same `id`. PROPS
//                 are shallow-merged so a `{title}`-only update does
//                 not erase prior `{rows, status, ...}`. The UI
//                 re-renders in place at the same key.
//   merge:false →  appends a NEW entry under the same `id` (rare;
//                 default).
//
// Tool-call pattern (OSS `examples/ui-react`) has no built-in merge —
// re-emits the whole tool_call payload on every token chunk.
// We adopt the LangSmith merge semantics because the `{name, props}`
// pair is finer-grained and friendlier to slow-changing LLM artifacts.

import type { GuPart, MessagePart } from './types';

/** Apply a gu chunk to an existing parts array.
 *  - If `update.id` matches an existing gu part: shallow-merge
 *    `props` onto that part's props (old keys preserved unless
 *    overwritten), keep the same key in the array so React reuses
 *    the mounted component.
 *  - Otherwise appends the new part at the tail.
 *  - Text parts are unaffected. */
export function mergeGuParts(prev: readonly MessagePart[], update: GuPart): MessagePart[] {
  const out = prev.slice();
  if (update.id) {
    const idx = out.findIndex((p) => p.kind === 'gu' && p.id === update.id);
    if (idx >= 0) {
      const existing = out[idx] as GuPart;
      out[idx] = {
        ...existing,
        props: { ...existing.props, ...update.props },
      };
      return out;
    }
  }
  out.push(update);
  return out;
}

/** Drop all parts whose gu id is in the given set (RemoveUIMessage
 *  semantic). Text parts are never affected. */
export function removeGuParts(prev: readonly MessagePart[], ids: readonly string[]): MessagePart[] {
  if (ids.length === 0) return prev.slice();
  const drop = new Set(ids);
  return prev.filter((p) => !(p.kind === 'gu' && p.id && drop.has(p.id)));
}
