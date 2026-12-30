// QQ chunked media upload: completion follows the official merge body with
// srv_send_msg false, so the explicit msg_type=7 send is the only message and
// owns its (msg_id, msg_seq) slot instead of colliding with an auto-sent one.
import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import { QQBotAdapter } from '@lucky/gateway/platforms/qqbot.js'

void test('chunked voice upload completes without auto-send and sends media once with msg_seq', async () => {
  const posts: Array<{ url: string; body: Record<string, unknown> }> = []
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url === 'https://api.sgroup.qq.com/gateway/bot') return Response.json({ url: 'wss://example.invalid' })
    if (method === 'PUT') return new Response(null, { status: 200 })
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
    posts.push({ url, body })
    if (url.endsWith('/upload_prepare')) {
      return Response.json({
        upload_id: 'up-1',
        block_size: 100,
        parts: [{ part_index: 1, block_size: 100, presigned_url: 'https://cos.example/part-1' }],
        concurrency: 1,
        retry_timeout: 1,
      })
    }
    if (url.endsWith('/upload_part_finish')) return Response.json({})
    if (url.endsWith('/files')) return Response.json({ file_info: 'file-info-1' })
    if (url.endsWith('/messages')) return Response.json({ id: 'sent-1' })
    return new Response('not found', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  try {
    const adapter = new QQBotAdapter('inst')
    const internal = adapter as unknown as {
      accessToken: string
      tokenExpiresAt: number
      chatRoutes: Map<string, unknown>
      passive: Map<string, unknown>
    }
    internal.accessToken = 'token'
    internal.tokenExpiresAt = Date.now() + 600_000
    internal.chatRoutes.set('chat', { type: 'c2c', id: 'chat' })
    internal.passive.set('chat', { msgId: 'msg-1', seq: 0 })

    const result = await adapter.sendVoice('chat', Buffer.from('audio'), undefined, {
      fileName: 'reply.ogg',
      source: '',
      isVoice: true,
    })
    assert.equal(result.success, true)
    const complete = posts.find(post => post.url.endsWith('/files'))
    assert.deepEqual(complete?.body, {
      file_type: 3,
      file_name: 'reply.ogg',
      srv_send_msg: false,
      upload_id: 'up-1',
    })
    const messages = posts.filter(post => post.url.endsWith('/messages'))
    assert.equal(messages.length, 1)
    assert.deepEqual(messages[0]?.body, {
      msg_type: 7,
      media: { file_info: 'file-info-1' },
      msg_id: 'msg-1',
      msg_seq: 1,
    })
  } finally {
    vi.unstubAllGlobals()
  }
})
