// Self-check for the progressive-edit sink's segment rule. Run from apps/server:
//   pnpm selfcheck
//
// An empty delta is the segment break: the segment streamed so far is sealed
// with a closing edit and the next one opens a message of its own, so a
// preamble and the answer after a tool call are two messages instead of one
// glued paragraph. A sink with no live message (no edit seam, or an edit that
// failed) never seals — the caller sends the whole reply once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { BasePlatformAdapter } from './base-adapter.js'

const { createStreamedReply } = await import('./streaming.js')

interface Call {
  op: 'send' | 'edit'
  content: string
  finalize: boolean
}

/** An adapter that records what the sink put on the wire. `editMessage` is
 *  absent for a platform with no message-edit API (weixin, dingtalk, …). */
function recorder(editable: boolean): { adapter: BasePlatformAdapter; calls: Call[] } {
  const calls: Call[] = []
  let n = 0
  const adapter: BasePlatformAdapter = {
    platform: 'inst',
    kind: 'telegram',
    displayName: 'test',
    connect: () => Promise.resolve(true),
    disconnect: () => Promise.resolve(),
    send: (_chatId: string, content: string, _replyTo?: string, m?: Record<string, unknown>) => {
      calls.push({ op: 'send', content, finalize: m?.finalize === true })
      return Promise.resolve({ success: true, messageId: `m${++n}` })
    },
    editMessage: (_chatId: string, _messageId: string, content: string, m?: Record<string, unknown>) => {
      calls.push({ op: 'edit', content, finalize: m?.finalize === true })
      return Promise.resolve({ success: true, messageId: `m${n}` })
    },
  }
  // A platform with no message-edit API (weixin, dingtalk, …) has no seam.
  if (!editable) adapter.editMessage = undefined
  return { adapter, calls }
}

void test('a segment break seals the message and the next segment opens its own', async () => {
  const { adapter, calls } = recorder(true)
  const sink = createStreamedReply('telegram', 'inst', 'chat', () => adapter)
  const preamble = '前面一段'.repeat(8)
  const answer = '后面一段'.repeat(40) // over the flush threshold, like a real reply
  sink.onDelta(preamble)
  sink.onDelta('') // tool boundary
  sink.onDelta(answer)
  assert.equal(await sink.finalize(), true)
  // One message per segment, each closed with a finalize edit — never a single
  // message carrying both segments.
  assert.deepEqual(
    calls.map(c => `${c.op}:${c.finalize}:${c.content}`),
    [`send:false:${preamble}`, `edit:true:${preamble}`, `send:false:${answer}`, `edit:true:${answer}`],
  )
})

void test('a break before any text opens nothing', async () => {
  const { adapter, calls } = recorder(true)
  const sink = createStreamedReply('telegram', 'inst', 'chat', () => adapter)
  sink.onDelta('') // a tool call in an assistant message that wrote no text
  sink.onDelta('回答')
  assert.equal(await sink.finalize(), true)
  assert.deepEqual(calls.map(c => c.op), ['send', 'edit'])
})

void test('a segment over the cap keeps its tail instead of dropping it', async () => {
  const { adapter, calls } = recorder(true)
  const sink = createStreamedReply('telegram', 'inst', 'chat', () => adapter)
  const long = `头部${'x'.repeat(4100)}尾巴`
  sink.onDelta(long)
  sink.onDelta('')
  assert.equal(await sink.finalize(), true)
  const sent = calls.filter(c => c.op === 'send')
  assert.equal(sent[0]?.content, `头部${'x'.repeat(4094)}`) // the preview is capped
  assert.equal(sent[1]?.content.endsWith('尾巴'), true) // what the cap left over follows
})

void test('a closing segment still inside the throttle window is sent, not dropped', async () => {
  const { adapter, calls } = recorder(true)
  const sink = createStreamedReply('telegram', 'inst', 'chat', () => adapter)
  sink.onDelta('前面一段')
  sink.onDelta('')
  sink.onDelta('尾') // short and immediate: no flush tick fires for it
  assert.equal(await sink.finalize(), true)
  assert.deepEqual(calls.map(c => c.content), ['前面一段', '前面一段', '尾'])
})

void test('a settled segment is stripped, a preview is not', async () => {
  const { adapter, calls } = recorder(true)
  const ref = '![cat](C:\\pics\\cat.png)'
  const strip = (t: string): string => t.replace(ref, '').trim()
  const sink = createStreamedReply('telegram', 'inst', 'chat', () => adapter, strip)
  const text = `看这张图 ${ref}`
  sink.onDelta(text)
  sink.onDelta('') // the seal settles this segment
  assert.equal(await sink.finalize(), true)
  // The preview streamed the raw text (the reference is what the model wrote);
  // both SETTLED writes — the seal's closing edit and the plain send — carry
  // the stripped text, because the caller delivers the reference as an
  // attachment and the chat must not show it twice.
  assert.deepEqual(calls.map(c => `${c.op}:${c.finalize}:${c.content}`), [
    `send:false:${text}`,
    'edit:true:看这张图',
  ])
})

void test('a segment the throttle never flushed is sent stripped too', async () => {
  const { adapter, calls } = recorder(true)
  const sink = createStreamedReply('telegram', 'inst', 'chat', () => adapter, t => t.replace(/附图[^\s]*/g, '').trim())
  sink.onDelta('前面一段')
  sink.onDelta('')
  sink.onDelta('尾部附图C:\\a.png')
  assert.equal(await sink.finalize(), true)
  assert.deepEqual(calls.map(c => c.content), ['前面一段', '前面一段', '尾部'])
})

void test('without an edit seam the segments stay one reply for the caller', async () => {
  const { adapter, calls } = recorder(false)
  const sink = createStreamedReply('weixin', 'inst', 'chat', () => adapter)
  sink.onDelta('前面一段')
  sink.onDelta('')
  sink.onDelta('后面一段')
  // No live message, so nothing was sealed: the caller still owes the full
  // reply (and the sink must not post one platform message per tool call).
  assert.equal(await sink.finalize(), false)
  assert.deepEqual(calls, [])
})
