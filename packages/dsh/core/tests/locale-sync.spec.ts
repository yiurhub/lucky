// Self-check for the dsh locale settings mirror: read/write the `locale`
// row's `preference` field, validate BCP 47-style tags, and coalesce
// document-updated bursts into one deferred read.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { readDshLocale, watchDshLocale, writeDshLocale } from '@lucky/dsh-core/locale-sync.js'

function fakeCtx(initial: unknown, options: { failUpdate?: boolean; failDescribe?: boolean } = {}) {
  let preference = initial
  let listeners: Array<(ns: string, revision: number) => void> = []
  const updates: Array<{ ns: string; patch: object }> = []
  const ctx = {
    settings: {
      describe: () => {
        if (options.failDescribe === true) throw new Error('settings down')
        return [{ ns: 'locale', value: preference === undefined ? {} : { preference } }]
      },
      update: async (ns: string, patch: { preference?: string }) => {
        if (options.failUpdate === true) throw new Error('write failed')
        updates.push({ ns, patch })
        preference = patch.preference
        for (const fn of [...listeners]) fn('locale', 1)
      },
    },
    on: (event: string, fn: (ns: string, revision: number) => void) => {
      if (event === 'settings/document-updated') listeners.push(fn)
      return () => { listeners = listeners.filter(listener => listener !== fn) }
    },
  }
  return {
    ctx: ctx as unknown as Context,
    updates,
    setPreference: (value: unknown) => { preference = value },
    emit: (ns: string) => { for (const fn of [...listeners]) fn(ns, 2) },
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

void test('reads a valid preference and ignores absent or malformed values', () => {
  assert.equal(readDshLocale(fakeCtx('en').ctx), 'en')
  assert.equal(readDshLocale(fakeCtx('zh-CN').ctx), 'zh-CN')
  assert.equal(readDshLocale(fakeCtx(undefined).ctx), null)
  assert.equal(readDshLocale(fakeCtx('not a tag!').ctx), null)
  assert.equal(readDshLocale(fakeCtx('en', { failDescribe: true }).ctx), null)
})

void test('writes the locale namespace preference and rejects invalid tags', async () => {
  const store = fakeCtx(undefined)
  assert.equal(await writeDshLocale(store.ctx, 'zh'), true)
  assert.deepEqual(store.updates, [{ ns: 'locale', patch: { preference: 'zh' } }])

  assert.equal(await writeDshLocale(store.ctx, 'bad tag'), false)
  assert.equal(store.updates.length, 1)

  const failing = fakeCtx(undefined, { failUpdate: true })
  assert.equal(await writeDshLocale(failing.ctx, 'en'), false)
})

void test('watch defers and coalesces bursts, skips other namespaces, and disposes', async () => {
  const store = fakeCtx(undefined)
  const seen: string[] = []
  const off = watchDshLocale(store.ctx, (locale) => { seen.push(locale) })

  store.setPreference('en')
  store.emit('locale')
  store.emit('locale')
  store.emit('ui-theme')
  await sleep(10)
  assert.deepEqual(seen, ['en'])

  store.setPreference('zh')
  store.emit('locale')
  await sleep(10)
  assert.deepEqual(seen, ['en', 'zh'])

  store.setPreference('en')
  off()
  store.emit('locale')
  await sleep(10)
  assert.deepEqual(seen, ['en', 'zh'])
})
