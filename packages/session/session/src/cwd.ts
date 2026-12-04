/** Working-directory path resolution — engine-neutral: a user string is
 *  `~`-expanded and made absolute, and rejected unless it is a directory. */

import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export async function resolveSessionCwd(input: string): Promise<string | undefined> {
  const expanded = input.startsWith('~') ? join(homedir(), input.slice(1)) : input
  const abs = resolve(expanded)
  try {
    await access(abs)
    return abs
  } catch {
    return undefined
  }
}
