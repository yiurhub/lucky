/** Which tools the console left on (`~/.lucky/tools.json`). A tool the file
 *  does not mention reads as enabled, and an unreadable file as "nothing is
 *  switched off" — the rule the tools route reports and every holder of a
 *  registration applies for itself. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getLuckyDir } from '@lucky/home-paths'

export async function enabledTools(): Promise<Record<string, boolean>> {
  try {
    const raw = await readFile(join(getLuckyDir(), 'tools.json'), 'utf-8')
    return (JSON.parse(raw) as { enabled?: Record<string, boolean> }).enabled ?? {}
  } catch {
    return {}
  }
}
