/** The durable theme preference — lucky's own file, readable while the agent
 *  engine is down so the windows keep their palette. The engine mirror is the
 *  agent integration's business (`ctx.themeSync`). */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getLuckyDir } from '@lucky/home-paths'

export type ThemeMode = 'light' | 'dark' | 'system'

function themeFile(): string {
  return join(getLuckyDir(), 'theme.json')
}

function isMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system'
}

export async function readThemePreference(): Promise<ThemeMode | null> {
  try {
    const row = JSON.parse(await readFile(themeFile(), 'utf8')) as { mode?: unknown }
    return isMode(row.mode) ? row.mode : null
  } catch {
    return null
  }
}

export async function writeThemePreference(mode: ThemeMode): Promise<void> {
  await mkdir(getLuckyDir(), { recursive: true })
  await writeFile(themeFile(), JSON.stringify({ mode }), 'utf8')
}
