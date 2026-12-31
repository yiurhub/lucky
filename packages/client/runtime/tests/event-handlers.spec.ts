// @vitest-environment jsdom
/// <reference types="node" />
import { afterEach, beforeEach, test } from 'vitest'
import assert from 'node:assert/strict'
import { bus } from '@lucky/client-runtime/events/event-bus.js'
import { dispatchServerEvent } from '@lucky/client-runtime/events/event-handlers.js'

let events: Array<{ event: string; payload: unknown }>
let offs: Array<() => void>

beforeEach(() => {
  events = []
  offs = ['chat:ai-notice', 'chat:ai-start', 'chat:ai-token', 'chat:ai-bubble-end', 'chat:ai-end']
    .map(event => bus.on(event, (payload) => { events.push({ event, payload }) }))
})

afterEach(() => {
  for (const off of offs) off()
})

void test('cron and task results surface as display-only notices, never as a turn end', () => {
  dispatchServerEvent('cron.result', { text: 'cron finished' })
  dispatchServerEvent('task.result', { assistantMsg: { content: 'task finished' } })
  assert.deepEqual(events, [
    { event: 'chat:ai-notice', payload: { text: 'cron finished' } },
    { event: 'chat:ai-notice', payload: { text: 'task finished' } },
  ])
})

void test('background agent completion/failure becomes a notice without ending the live turn', () => {
  dispatchServerEvent('agent.done', { agentName: 'worker', result: 'all green' })
  dispatchServerEvent('agent.done', { agentName: 'worker', error: 'boom' })
  assert.deepEqual(events, [
    { event: 'chat:ai-notice', payload: { text: '[background agent @worker completed]\nall green' } },
    { event: 'chat:ai-notice', payload: { text: '[background agent @worker failed]\nboom' } },
  ])
})

void test('empty result payloads are dropped silently', () => {
  dispatchServerEvent('cron.result', { text: '   ' })
  assert.deepEqual(events, [])
})
