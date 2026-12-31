/** Message dictionaries and locale state in dsh's client-locale shape.
 *
 *  Each feature owns a flat `key → template` dictionary per locale, registers
 *  it once under a namespace, and translates through a bound function:
 *  `{name}` placeholders interpolate, the active locale falls back to English
 *  and then to dsh's shared common dictionaries, and React consumers subscribe
 *  through `useT` so a locale switch re-renders. The durable preference is
 *  dsh's `locale.preference` setting through the locale-sync plugin; windows
 *  without a backend mirror it over the `storage` event.
 */

import { useSyncExternalStore } from 'react'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'

export type BuiltInLocaleId = 'zh' | 'en'
/** Baseline locales plus any language-pack id registered at runtime. */
export type LocaleId = string
export type LocaleDict = Record<string, string>
export type LocalePair = Readonly<Record<BuiltInLocaleId, LocaleDict>> & Readonly<Record<string, LocaleDict | undefined>>
export type Translate = (key: string, params?: Record<string, unknown>) => string

export interface LocaleSnapshot {
  readonly locale: LocaleId
  readonly revision: number
}

/** Baseline locale ids and their labels in their own language, like dsh's catalog. */
export const LOCALE_IDS: readonly BuiltInLocaleId[] = ['zh', 'en']
export const LOCALE_LABELS: Readonly<Record<BuiltInLocaleId, string>> = { zh: '中文', en: 'English' }

const STORAGE_KEY = 'dsh:locale'
/** BCP 47-style language tag; mirrors dsh's locale settings validation. */
const LOCALE_ID_PATTERN = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u
/** Cross-feature dictionaries dsh ships for its built-in locales. */
const COMMON_DICTIONARIES: Readonly<Record<string, LocaleDict | undefined>> = { zh: commonZh, en: commonEn }

export function isLocaleId(value: unknown): value is LocaleId {
  return typeof value === 'string' && LOCALE_ID_PATTERN.test(value)
}

function detectLocale(): LocaleId {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored !== null && isLocaleId(stored)) return stored
  } catch {
    /* storage unavailable in private/isolated contexts */
  }
  const navigatorLanguages = typeof navigator === 'undefined'
    ? []
    : navigator.languages.length > 0 ? navigator.languages : [navigator.language]
  return navigatorLanguages.some(language => /^zh\b/i.test(language)) ? 'zh' : 'en'
}

interface DocumentLike {
  documentElement: { lang: string }
}

interface WindowLike {
  addEventListener(type: string, listener: (event: { key: string | null; newValue: string | null }) => void): void
}

function documentLike(): DocumentLike | undefined {
  return (globalThis as { document?: DocumentLike }).document
}

function windowLike(): WindowLike | undefined {
  return (globalThis as { window?: WindowLike }).window
}

function syncDocumentLanguage(locale: LocaleId): void {
  const doc = documentLike()
  if (doc === undefined) return
  const language = locale === 'zh' ? 'zh-CN' : locale
  if (doc.documentElement.lang !== language) doc.documentElement.lang = language
}

let snapshot: LocaleSnapshot = { locale: detectLocale(), revision: 0 }
const listeners = new Set<() => void>()
const dictionaries = new Map<string, Partial<Record<string, LocaleDict>>>()
const bound = new Map<string, Translate>()

function persist(locale: LocaleId): void {
  try {
    localStorage.setItem(STORAGE_KEY, locale)
  } catch {
    /* best effort persistence */
  }
}

function publish(locale: LocaleId): void {
  snapshot = { locale, revision: snapshot.revision + 1 }
  syncDocumentLanguage(locale)
  for (const listener of [...listeners]) listener()
}

if (windowLike() !== undefined) {
  syncDocumentLanguage(snapshot.locale)
  // Another window switched the locale: mirror the stored preference locally.
  windowLike()?.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY || event.newValue === null || !isLocaleId(event.newValue)) return
    if (event.newValue !== snapshot.locale) publish(event.newValue)
  })
}

/** Current immutable locale snapshot. */
export function getLocaleSnapshot(): LocaleSnapshot {
  return snapshot
}

/** Subscribe to locale or dictionary-revision changes. */
export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** The backend/dsh sync face, installed by the locale-sync plugin. */
export interface LocaleRemote {
  read(): Promise<string | null>
  write(locale: string): void
}

let remote: LocaleRemote | null = null

/** Install the backend sync face and adopt its current value. */
export function bindLocaleRemote(next: LocaleRemote | null): void {
  remote = next
  if (next === null) return
  void next.read()
    .then((nextLocale) => {
      if (nextLocale !== null) adoptRemoteLocale(nextLocale)
    })
    .catch(() => undefined)
}

/** Adopt a preference that came from dsh without echoing it back. */
export function adoptRemoteLocale(next: string): void {
  if (!isLocaleId(next) || next === snapshot.locale) return
  persist(next)
  publish(next)
}

/** Switch the active locale and persist it for dsh and every window of this origin. */
export function setLocale(locale: LocaleId): void {
  if (!isLocaleId(locale)) return
  persist(locale)
  if (snapshot.locale !== locale) publish(locale)
  remote?.write(locale)
}

/** Register one namespace's dictionaries. Re-registering replaces them so a
 *  hot-reloaded plugin module refreshes its copy instead of throwing. */
export function registerMessages(namespace: string, dictionariesForNs: LocalePair): () => void {
  dictionaries.set(namespace, dictionariesForNs)
  publish(snapshot.locale)
  return () => {
    if (dictionaries.get(namespace) !== dictionariesForNs) return
    dictionaries.delete(namespace)
    publish(snapshot.locale)
  }
}

function interpolate(template: string, params: Record<string, unknown> | undefined): string {
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/gu, (match, name: string) => {
    const value = params[name]
    if (value === undefined) return match
    if (typeof value === 'string') return value
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
    return JSON.stringify(value)
  })
}

function lookup(namespace: string, key: string, locale: LocaleId): string | undefined {
  const table = dictionaries.get(namespace)
  const feature = table?.[locale]?.[key] ?? table?.en?.[key]
  if (feature !== undefined) return feature
  return COMMON_DICTIONARIES[locale]?.[key] ?? COMMON_DICTIONARIES.en?.[key]
}

/** Read a message at call time (for stores/handlers outside React render). */
export function translate(namespace: string, key: string, params?: Record<string, unknown>): string {
  const template = lookup(namespace, key, snapshot.locale) ?? key
  return interpolate(template, params)
}

/** Stable per-namespace translate function (dsh `ctx.locale.bind` shape). */
export function bindMessages(namespace: string): Translate {
  let fn = bound.get(namespace)
  if (fn === undefined) {
    fn = (key: string, params?: Record<string, unknown>) => translate(namespace, key, params)
    bound.set(namespace, fn)
  }
  return fn
}

/** Subscribe a component to locale changes and return its translator. */
export function useT(namespace: string): Translate {
  useSyncExternalStore(subscribeLocale, getLocaleSnapshot, getLocaleSnapshot)
  return bindMessages(namespace)
}
