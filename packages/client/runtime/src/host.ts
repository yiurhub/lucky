// The host bridge. A document served by the desktop shell has one — window
// control, native dialogs, the local recognizer, the bubble overlay — and a
// browser has none. Resolved once, so a capability is either there or it is
// not: the UI reads `shell` to decide whether to offer what only a shell can do.
import type { LuckyAPI } from '@lucky/contracts/env'

/** The desktop shell's native bridge, or null in a browser. */
export const shell: LuckyAPI | null = (globalThis as { lucky?: LuckyAPI }).lucky ?? null
