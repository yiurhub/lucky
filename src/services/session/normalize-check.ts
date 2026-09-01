/** One-shot self-check: /history ids (extractMessageId) must equal the
 *  archive's message_id derivation (messageArchiveId) on every shape, and
 *  never degrade to the positional `msg_{i}` fallback. Run: npx tsx src/services/session/normalize-check.ts */
import assert from 'node:assert';
import { HumanMessage, ToolMessage, AIMessage } from '@langchain/core/messages';
import { normalizeMessage } from './normalize.js';
import { messageArchiveId } from '@/agents/checkpoint/fts.js';

// The archive stores JSON of the message ({lc:1} dict shape after
// deflate/inflate) — JSON round-trip mirrors the checkpoint round-trip.
const roundTrip = (m: unknown) => JSON.parse(JSON.stringify(m));
const idx = (msgs: unknown[], i: number): string | undefined => {
  const n = normalizeMessage(msgs[i], Date.now(), new Map());
  return n.id;
};

// Live shapes (as the loop holds them) and their {lc:1} checkpoint round-trips.
const human = new HumanMessage({
  content: 'hi',
  id: 'urn:backend-owned-uuid',
  additional_kwargs: { createdAt: 1234 } as any,
});
const tool = new ToolMessage({ content: 'ok', tool_call_id: 'call_abc' });
const ai = new AIMessage({ content: 'yo', id: 'assistant-1' });

for (const shape of [human, roundTrip(human), tool, roundTrip(tool), ai, roundTrip(ai)]) {
  // id must match the archive key AND be a stable string (never msg_{i})
  assert.ok(!!messageArchiveId(shape), `archive derivation missing for ${JSON.stringify(shape).slice(0, 60)}`);
  assert.equal(idx([shape], 0), messageArchiveId(shape), `normalize id != archive id`);
  const id = idx([shape], 0);
  assert.ok(!!id && !id.startsWith('msg_'), `positional fallback leaked`);
}

// Tool rows key off tool_call_id (stable across turns, unlike msg_{i}).
const t = idx([tool], 0);
assert.equal(t, 'tool:call_abc');
// Backend-owned uuid flows through the round-trip unchanged.
const h = idx([human], 0);
assert.equal(h, 'urn:backend-owned-uuid');
// Ordering no longer matters: same message at any index → same id.
assert.equal(idx([ai, tool, human], 2), h);
assert.equal(idx([human, ai, tool], 1), 'assistant-1');
console.log('ok — normalize ids match archive ids on live + checkpoint shapes');
