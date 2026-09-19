import { execSync } from 'node:child_process'

/** Put a Windows console on UTF-8 (code page 65001). The console defaults to
 *  the system code page — 936/GBK on Chinese Windows — while Node writes
 *  UTF-8, so every non-ASCII line (a `✗` banner, a Chinese log) renders as
 *  mojibake until this runs. Call once per process entry, before the first
 *  write: `execSync` runs through cmd.exe and shares our console, so the
 *  change sticks for us and for children that inherit the console. A no-op
 *  off Windows and on a GUI process with no console attached. */
export function ensureUtf8Console(): void {
  if (process.platform !== 'win32') return
  try {
    execSync('chcp 65001', { stdio: 'ignore' })
  } catch {
    /* no console (GUI launch) or no cmd.exe — nothing to fix */
  }
}
