/** The one place `~/.lucky` is derived. Every other module — config, logging,
 *  services — takes the path from here, so a moved home moves once (dsh keeps
 *  the same split in its own `util/home-paths`). */
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Root of the on-disk user store (`~/.lucky/`). */
export function getLuckyDir(): string {
  return join(homedir(), '.lucky')
}

/** The profile form this process runs as — dsh's profile names: the desktop
 *  shell (its backend spawned with `LUCKY_DESKTOP=1`) owns `desktop`; the
 *  browser-facing web head boots `web`. One profile per app form, like dsh. */
export function activeProfileName(): 'web' | 'desktop' {
  return process.env.LUCKY_DESKTOP === '1' ? 'desktop' : 'web'
}
