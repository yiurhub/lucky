/** The lucky-side theme preference, mirrored to dsh's own `ui-theme` settings.
 *  dsh's agents window is the other control surface: a change there lands on
 *  `settings/document-updated`, is persisted here, and is broadcast on lucky's
 *  bus so every window follows. The file is durable on its own, so lucky keeps
 *  its palette while the dsh host is down. */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import { getLuckyDir } from '@lucky/home-paths'
import { bus } from '@lucky/events'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'

const log = logger('theme-sync')

export type ThemeMode = 'light' | 'dark' | 'system'

/** dsh's theme plugin settings namespace (its config-form entry id). */
const THEME_NS = 'ui-theme'

let attached: Context | null = null

function isMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system'
}

function themeFile(): string {
  return join(getLuckyDir(), 'theme.json')
}

async function readFileMode(): Promise<ThemeMode | null> {
  try {
    const row = JSON.parse(await readFile(themeFile(), 'utf8')) as { mode?: unknown }
    return isMode(row.mode) ? row.mode : null
  } catch {
    return null
  }
}

async function writeFileMode(mode: ThemeMode): Promise<void> {
  try {
    await mkdir(getLuckyDir(), { recursive: true })
    await writeFile(themeFile(), JSON.stringify({ mode }), 'utf8')
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'theme file write failed')
  }
}

function readDshMode(ctx: Context): ThemeMode | null {
  try {
    const form = ctx.settings.describe().find(row => row.ns === THEME_NS)
    const value = form?.value as { preference?: unknown } | undefined
    return isMode(value?.preference) ? value.preference : null
  } catch {
    return null
  }
}

async function writeDshMode(ctx: Context, mode: ThemeMode): Promise<boolean> {
  try {
    await ctx.settings.update(THEME_NS, { preference: mode })
    return true
  } catch (e) {
    log.warn({ err: errorMessage(e) }, 'dsh theme write failed')
    return false
  }
}

/** Attach the dsh settings listener once per host tree (a restart is a new
 *  context, so the effect must be re-installed on it). */
export function installThemeSync(ctx: Context): void {
  if (attached === ctx) return
  attached = ctx
  ctx.on('settings/document-updated', (ns: string) => {
    if (ns !== THEME_NS) return
    const mode = readDshMode(ctx)
    if (mode === null) return
    void writeFileMode(mode)
    bus.emit('theme:changed', { mode })
  })
}

/** Read the durable preference: lucky's file first, then dsh's settings. */
export async function readThemePreference(ctx?: Context): Promise<ThemeMode | null> {
  const stored = await readFileMode()
  if (stored !== null) return stored
  return ctx === undefined ? null : readDshMode(ctx)
}

/** Persist the preference locally and mirror it into dsh when the host is up.
 *  @returns whether dsh accepted the write. */
export async function writeThemePreference(ctx: Context | undefined, mode: ThemeMode): Promise<boolean> {
  await writeFileMode(mode)
  return ctx === undefined ? false : writeDshMode(ctx, mode)
}
