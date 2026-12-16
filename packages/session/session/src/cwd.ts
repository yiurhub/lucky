/** Working-directory path resolution — engine-neutral: a user string is
 *  `~`-expanded and made absolute, and rejected unless it is a directory. */

import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export async function resolveSessionCwd(input: string): Promise<string | undefined> {
  const expanded = input === '~' || input.startsWith('~/') || input.startsWith('~\\')
    ? join(homedir(), input.slice(1))
    : input
  const abs = resolve(expanded)
  try {
    return (await stat(abs)).isDirectory() ? abs : undefined
  } catch {
    return undefined
  }
}
