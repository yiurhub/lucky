/** The one place `~/.lucky` is derived. Every other module — config, logging,
 *  services — takes the path from here, so a moved home moves once (dsh keeps
 *  the same split in its own `util/home-paths`). */
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Root of the on-disk user store (`~/.lucky/`). */
export function getLuckyDir(): string {
  return join(homedir(), '.lucky');
}
