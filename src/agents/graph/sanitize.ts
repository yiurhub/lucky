/** Message-list shape repair: system-first ordering, tool-call pairing,
 *  compaction-marker stripping. Pure functions; the agent loop calls these
 *  on every checkpoint reload to keep the LLM provider's input shape valid. */
import type { BaseMessage } from '@langchain/core/messages';
import { RemoveMessage, ToolMessage } from '@langchain/core/messages';
import { getMsgType, rebuildMessage } from './types.js';

export function ensureSystemFirst(msgs: BaseMessage[]): BaseMessage[] {
  // Filter out empty objects {} left by LangGraph's RemoveMessage in the
  // checkpoint channel — these crash LLM calls with "Unable to coerce".
  const valid = msgs.filter(
    (m: any) => m && typeof m === 'object' && (getMsgType(m) || m._getType?.() || m.kwargs || m.lc)
  );
  const nonSystem = valid.filter((m: any) => getMsgType(m) !== 'system');
  const lastSystem = [...valid].reverse().find((m: any) => getMsgType(m) === 'system');
  const clean = lastSystem ? [lastSystem, ...nonSystem] : nonSystem;
  // rebuildMessage returns null for unrecoverable entries (empty {}) — drop them.
  const out: BaseMessage[] = [];
  for (const m of clean) {
    const r = rebuildMessage(m);
    if (r) out.push(r);
  }
  return out;
}

/** Enforce the tool-call pairing invariant on a message list so the LLM
 *  provider never sees a malformed tool turn (Anthropic / OpenAI reject
 *  these with error 2013, "tool call result does not follow tool call"):
 *  (1) every ToolMessage's tool_call_id must match a tool_use some AIMessage
 *  declared — orphan results are dropped and purged from the checkpoint;
 *  (2) every tool_use must be followed by exactly one ToolMessage — a
 *  missing result is backfilled with a stub, duplicate results collapse.
 *
 *  Tool-use ids are read from `m.tool_calls`, `m.additional_kwargs.tool_calls`
 *  (older Anthropic v0), or `m.content[]` blocks of type "tool_use"
 *  (LangChain v1 output). Reading a content block also backfills
 *  `m.tool_calls` so downstream nodes see a consistent shape.
 *
 *  Returns the repaired array plus RemoveMessage entries for dropped tool
 *  messages so the caller can emit them in its state update and purge the
 *  persisted checkpoint. Exported so subgraphs (task/cron executors) apply
 *  the same repair — they invoke the LLM directly, bypassing callModel. */
export function sanitizeToolMessages(messages: BaseMessage[]): { messages: BaseMessage[]; removals: RemoveMessage[] } {
  const readToolCallId = (m: any) => m.tool_call_id ?? m.lc_kwargs?.tool_call_id ?? m.additional_kwargs?.tool_call_id;
  const msgId = (m: any) => m.id ?? m.lc_kwargs?.id;

  /** Tool-use ids an AIMessage declares, plus backfill entries when
   *  tool_use blocks live in `m.content` but are missing from `m.tool_calls`.
   *  Pass 2 clones the AIMessage with the merged list so we never mutate
   *  the persisted checkpoint in place (an in-place push would accumulate
   *  across turns). */
  const declaredIds = (m: any): { ids: string[]; backfill: Array<{ id: string; name: string; args: any }> } => {
    const ids: string[] = [];
    const push = (id?: string) => {
      if (id && !ids.includes(id)) ids.push(id);
    };
    for (const tc of m.tool_calls ?? []) push(tc?.id);
    for (const tc of m.additional_kwargs?.tool_calls ?? []) push(tc?.id);
    const backfill: Array<{ id: string; name: string; args: any }> = [];
    if (Array.isArray(m.content)) {
      const existingIds = new Set(ids);
      for (const block of m.content) {
        if ((block?.type === 'tool_use' || block?.type === 'server_tool_use') && block.id) {
          push(block.id);
          if (!existingIds.has(block.id)) {
            backfill.push({ id: block.id, name: block.name, args: block.input });
            existingIds.add(block.id);
          }
        }
      }
    }
    return { ids, backfill };
  };

  // Pass 1: collect declared tool_use ids by AIMessage position.
  const declared: Map<number, Set<string>> = new Map();
  for (let i = 0; i < messages.length; i++) {
    const m: any = messages[i];
    if (getMsgType(m) !== 'ai') continue;
    const { ids } = declaredIds(m);
    if (ids.length) declared.set(i, new Set(ids));
  }

  // Pass 2: walk the list, drop orphan results, backfill missing ones, and
  // clone AIMessages with merged tool_calls (so the LLM sees a consistent
  // shape). Track RemoveMessage entries for the dropped tool messages.
  const out: BaseMessage[] = [];
  const removals: RemoveMessage[] = [];
  const seenResults: Map<string, number> = new Map();

  for (let i = 0; i < messages.length; i++) {
    const m: any = messages[i];
    const tcid = readToolCallId(m);
    if (tcid) {
      // Find the AIMessage that declared this tool_use (any earlier index).
      let declaredHere = false;
      for (const [aiIdx, ids] of declared) {
        if (ids.has(tcid)) {
          declaredHere = true;
          break;
        }
      }
      if (!declaredHere) {
        const id = msgId(m);
        if (id) removals.push(new RemoveMessage({ id }));
        continue;
      }
      // Collapse duplicate results for the same tool_call_id (keep the last).
      const prev = seenResults.get(tcid);
      if (prev !== undefined) {
        const id = msgId(m);
        if (id) removals.push(new RemoveMessage({ id }));
        continue;
      }
      seenResults.set(tcid, i);
    }
    // Backfill AIMessage tool_calls if missing in `m.tool_calls` but declared
    // via content blocks (LangChain v1 emits tool_use inside content).
    if (getMsgType(m) === 'ai') {
      const { ids, backfill } = declaredIds(m);
      const tcArr = m.tool_calls ?? [];
      const have = new Set(tcArr.map((tc: any) => tc.id));
      const merged = [...tcArr];
      for (const bf of backfill) {
        if (!have.has(bf.id)) merged.push({ id: bf.id, name: bf.name, args: bf.args });
      }
      if (merged.length !== tcArr.length) {
        // Clone so we never mutate the persisted checkpoint.
        const cloned = new m.constructor({ ...m, tool_calls: merged });
        out.push(cloned as BaseMessage);
        continue;
      }
    }
    out.push(m);
  }

  // Pass 3: backfill a stub ToolMessage for any declared tool_use missing a
  // result, inserted IMMEDIATELY after its declaring AIMessage. A tail-appended
  // stub lands after a later human/AI message → provider error 2013 "tool call
  // result does not follow tool call". Rebuild from `out` so cloned AIs whose
  // tool_calls were merged in Pass 2 are honoured.
  const rebuilt: BaseMessage[] = [];
  for (let i = 0; i < out.length; i++) {
    const m: any = out[i];
    rebuilt.push(m);
    if (getMsgType(m) !== 'ai') continue;
    for (const id of declaredIds(m).ids) {
      if (!seenResults.has(id)) rebuilt.push(new ToolMessage({ content: '(no result)', tool_call_id: id }));
    }
  }

  return { messages: rebuilt, removals };
}

/** Drop compaction-summary markers that should never reach the LLM's input
 *  (a few helper libraries print "[summary: ...]" tokens that pollute the
 *  context). Pure regex; cheap. */
export function stripCompactionMarkers(text: string): string {
  return text.replace(/\[summary:[^\]]*\]/g, '').trim();
}
