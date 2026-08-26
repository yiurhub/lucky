/** Message-list reducer used by `updateAgentState` + the loop's checkpoint
 *  merge: RemoveMessage entries drop their target ids; any other message
 *  replaces an existing one with the same id, else appends. Reads id/type
 *  defensively so it works on both live BaseMessage instances (from callers)
 *  and the lc-serialised dicts a decoded checkpoint carries. */
import type { BaseMessage } from '@langchain/core/messages';

export function applyMessagesReducer(existing: BaseMessage[], update: BaseMessage[]): BaseMessage[] {
  const removes = new Set<string>();
  const adds: BaseMessage[] = [];
  for (const m of update as any[]) {
    const typeName = typeof m?._getType === 'function' ? m._getType() : undefined;
    const serCls = Array.isArray(m?.id) ? String(m.id[m.id.length - 1]) : undefined;
    if (typeName === 'remove' || (serCls ?? '').toLowerCase() === 'removemessage') {
      const rid = typeof m?.id === 'string' ? m.id : m?.kwargs?.id;
      if (typeof rid === 'string') removes.add(rid);
    } else {
      adds.push(m as BaseMessage);
    }
  }
  const addIds = new Set(
    adds
      .map((m: any) => (typeof m?.id === 'string' ? m.id : m?.kwargs?.id))
      .filter((x): x is string => typeof x === 'string')
  );
  if (!removes.size && !addIds.size) return [...existing, ...adds];
  const base = existing.filter((m: any) => {
    const mid = typeof m?.id === 'string' ? m.id : m?.kwargs?.id;
    return !(typeof mid === 'string' && (removes.has(mid) || addIds.has(mid)));
  });
  return [...base, ...adds];
}
