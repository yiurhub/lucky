// The host bridge — the one module that knows a desktop shell may be wrapping
// this document. A browser has none, so every call is null-safe and every
// subscription a no-op disposer; the UI reads `shell` to decide what to offer.
import type { LuckyAPI } from '@lucky/contracts/env'
import { getDshInfo } from './apis/dsh.js'

/// <reference types="vite/client" />

/** What the shell reports about itself — the About panel's payload. */
export type ShellInfo = Awaited<ReturnType<LuckyAPI['system']['info']>>

/** The shell's native bridge, or null in a browser. */
export const shell: LuckyAPI | null = (globalThis as { lucky?: LuckyAPI }).lucky ?? null

/** Subscribe on the shell's event bus. A browser has no bus — and no second
 *  window to hear from — so the disposer is a no-op there. */
export function onShellEvent(channel: string, cb: (payload: unknown) => void): () => void {
  return shell?.events.on(channel, cb) ?? (() => undefined)
}

/** The one quit entry for every Lucky surface (tray menu, pet menu, plugins).
 *  The shell owns the actual app.quit handoff; a browser has no app to quit. */
export function quitApp(): Promise<void> {
  return shell?.app.quit() ?? Promise.resolve()
}

/** Open a window by name. The shell owns real OS windows; a browser gets the
 *  same document in a tab. `agents` is the one that differs — the shell hosts
 *  the dsh app as a view under its own titlebar, and a browser opens that
 *  host's own URL, which is what the backend reports it as. */
export function openShellWindow(name: string): void {
  if (shell !== null) {
    void shell.window.open(name)
    return
  }
  if (name === 'agents') {
    // Open the tab inside the click: a popup opened after the await is blocked.
    const tab = window.open('', '_blank')
    void getDshInfo()
      .then((info) => {
        if (tab !== null && info.authUrl) tab.location.href = info.authUrl
        else tab?.close()
      })
      .catch(() => { tab?.close() })
    return
  }
  window.open(`/?window=${encodeURIComponent(name)}`)
}
