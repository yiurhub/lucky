/** One-shot self-check: interrupted-turn recovery follows Hermes
 *  `replay_cleanup.py` semantics — side-effecting dangling calls become
 *  UNKNOWN tool results, read-only tails are dropped, mid-progress loops
 *  stay untouched. Run: npx tsx src/agents/core/recovery-check.ts */
import assert from 'node:assert';
import { AIMessage, ToolMessage } from '@langchain/core/messages';
import { stripDanglingToolCallTail } from './message-filter.js';

const out = (msgs: any[]) =>
  msgs.map((m) => ({
    type: m._getType?.() ?? m.type,
    id: m.tool_call_id,
    text: typeof m.content === 'string' ? m.content : '',
  }));

// 1. Side-effecting tail (bash) with no results → assistant kept, UNKNOWN result appended.
const sideEffecting = [new AIMessage({ content: 'calling', tool_calls: [{ id: 'c1', name: 'bash', args: {} }] })];
const r1 = stripDanglingToolCallTail(sideEffecting);
assert.equal(r1.length, 2, 'assistant + recovered result');
assert.equal((r1[1] as any).tool_call_id, 'c1');
assert.ok(String(r1[1].content).includes('[Orphan recovery: this tool may have executed'), 'UNKNOWN text');
assert.equal(r1[1].additional_kwargs?.effect_disposition, 'unknown');

// 2. Read-only tail (read) with no results → dropped entirely.
const readOnly = [new AIMessage({ content: '', tool_calls: [{ id: 'c2', name: 'read', args: {} }] })];
assert.equal(stripDanglingToolCallTail(readOnly).length, 0, 'read-only tail dropped');

// 3. Loop tail with unanswered call (results for EARLIER calls exist) →
//    only the dangling tail call is recovered as UNKNOWN.
const loopTail = [
  new AIMessage({ content: 't', tool_calls: [{ id: 'c3', name: 'bash', args: {} }] }),
  new ToolMessage({ content: 'done', tool_call_id: 'c3' }),
  new AIMessage({ content: 'still going', tool_calls: [{ id: 'c4', name: 'bash', args: {} }] }),
];
const r3 = stripDanglingToolCallTail(loopTail);
assert.equal(r3.length, 4, 'dangling tail recovered, earlier pair untouched');
assert.equal((r3[2] as any).tool_calls?.[0]?.id, 'c4', 'assistant kept');
assert.equal((r3[3] as any).tool_call_id, 'c4');
assert.ok(String(r3[3].content).includes('UNKNOWN'), 'tail call marked unknown');

// 4. Non-AI tail (killed after a result landed) → untouched.
const afterResult = [
  new AIMessage({ content: 't', tool_calls: [{ id: 'c5', name: 'bash', args: {} }] }),
  new ToolMessage({ content: 'done', tool_call_id: 'c5' }),
];
assert.equal(stripDanglingToolCallTail(afterResult).length, 2, 'tool-result tail untouched');

// 5. No tool calls at all → untouched.
assert.equal(stripDanglingToolCallTail([new AIMessage({ content: 'plain' })]).length, 1);

console.log('ok — recovery matches hermes replay_cleanup semantics');
void out;
