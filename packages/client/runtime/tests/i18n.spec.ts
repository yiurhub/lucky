import { describe, expect, it } from 'vitest'
import {
  adoptRemoteLocale,
  bindLocaleRemote,
  bindMessages,
  getLocaleSnapshot,
  isLocaleId,
  registerMessages,
  setLocale,
  translate,
} from '@lucky/client-runtime/i18n.js'

describe('client i18n', () => {
  it('registers bilingual dictionaries, interpolates params and follows the active locale', () => {
    const dispose = registerMessages('test.i18n', {
      zh: { greeting: '你好 {name}', count: '{n} 个' },
      en: { greeting: 'Hello {name}', count: '{n} items' },
    })
    try {
      setLocale('zh')
      expect(getLocaleSnapshot().locale).toBe('zh')
      const t = bindMessages('test.i18n')
      expect(t('greeting', { name: 'Lucky' })).toBe('你好 Lucky')
      expect(t('count', { n: 2 })).toBe('2 个')

      setLocale('en')
      expect(t('greeting', { name: 'Lucky' })).toBe('Hello Lucky')
      expect(t('count', { n: 2 })).toBe('2 items')
    } finally {
      dispose()
    }
  })

  it('falls back to English for a missing active-locale key and echoes unknown keys', () => {
    const dispose = registerMessages('test.fallback', {
      zh: { onlyZh: '仅中文' },
      en: { onlyZh: 'English only', fallback: 'Fallback {value}' },
    })
    try {
      setLocale('zh')
      expect(translate('test.fallback', 'fallback', { value: 'ok' })).toBe('Fallback ok')
      expect(translate('test.fallback', 'unknown.key')).toBe('unknown.key')
      expect(translate('test.fallback', 'fallback', {})).toBe('Fallback {value}')
    } finally {
      dispose()
    }
  })

  it('replaces re-registered dictionaries for a namespace', () => {
    const first = registerMessages('test.reload', { zh: { label: '旧' }, en: { label: 'old' } })
    setLocale('en')
    expect(translate('test.reload', 'label')).toBe('old')
    first()
    const second = registerMessages('test.reload', { zh: { label: '新' }, en: { label: 'new' } })
    try {
      expect(translate('test.reload', 'label')).toBe('new')
    } finally {
      second()
    }
  })

  it('falls back to dsh common dictionaries after feature active and feature en', () => {
    setLocale('zh')
    const dispose = registerMessages('test.common', {
      zh: {},
      en: { ok: 'feature en ok' },
    })
    try {
      // feature en outranks dsh's common zh under the active zh locale
      expect(translate('test.common', 'ok')).toBe('feature en ok')
      // a key no feature owns resolves through dsh's common dictionaries
      expect(translate('test.common', 'cancel')).toBe('取消')
      setLocale('en')
      expect(translate('test.common', 'ok')).toBe('feature en ok')
      expect(translate('test.common', 'cancel')).toBe('Cancel')
    } finally {
      dispose()
      setLocale('zh')
    }
  })

  it('accepts extra language-pack ids and falls back through common English', () => {
    const dispose = registerMessages('test.pack', {
      zh: { greet: '你好' },
      en: { greet: 'Hello' },
      ja: { greet: 'こんにちは' } as Record<string, string>,
    })
    try {
      setLocale('ja')
      expect(getLocaleSnapshot().locale).toBe('ja')
      expect(translate('test.pack', 'greet')).toBe('こんにちは')
      expect(translate('test.pack', 'ok')).toBe('OK')
    } finally {
      dispose()
      setLocale('zh')
    }
  })

  it('binds the backend locale preference, writes picks and adopts remote changes without echoing', async () => {
    const writes: string[] = []
    let readValue: string | null = 'en'
    bindLocaleRemote({
      read: async () => readValue,
      write: (locale) => { writes.push(locale) },
    })
    try {
      await new Promise((resolve) => { setTimeout(resolve, 0) })
      expect(getLocaleSnapshot().locale).toBe('en')
      setLocale('zh')
      expect(writes).toEqual(['zh'])
      expect(getLocaleSnapshot().locale).toBe('zh')
      adoptRemoteLocale('en')
      expect(writes).toEqual(['zh'])
      expect(getLocaleSnapshot().locale).toBe('en')
      adoptRemoteLocale('not a tag!')
      expect(getLocaleSnapshot().locale).toBe('en')
      expect(isLocaleId('zh-CN')).toBe(true)
      expect(isLocaleId('not a tag!')).toBe(false)
      readValue = null
      bindLocaleRemote(null)
      setLocale('zh')
      expect(writes).toEqual(['zh'])
    } finally {
      bindLocaleRemote(null)
      setLocale('zh')
    }
  })
})
