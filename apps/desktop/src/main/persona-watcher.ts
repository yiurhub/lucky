import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import chokidar from 'chokidar';
import { BrowserWindow } from 'electron';
import { PATHS } from './lucky-paths.js';

const PERSONA_JSON = /[/\\][^/\\]+[/\\]persona\.json$/;
const CONFIG_FILE = join(PATHS.root, 'config.json');

/** The session's persona binding — config.json's personas map (dsh-native
 *  sessions have no session.json row). Undefined when config is unreadable. */
async function boundPersona(sid: string): Promise<string | undefined> {
  try {
    const raw = JSON.parse(await readFile(CONFIG_FILE, 'utf-8')) as { personas?: Record<string, string> };
    return raw.personas?.[sid];
  } catch {
    return undefined;
  }
}

export function startPersonaWatcher(sessionId: string): () => void {
  const watcher = chokidar.watch([join(PATHS.characters, '**/persona.json'), CONFIG_FILE], {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 150 },
  });

  // Every window renders the list, so a file change has to reach all of them:
  // a write that never went through this process's persona IPC (the
  // `edit_persona` tool edits on the backend side) has no other notifier.
  const send = (channel: string, payload?: unknown): void => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send(channel, payload);
    }
  };

  // Only re-resolve the pet's persona when THIS session's binding actually
  // moves — config.json also carries every unrelated setting write.
  let lastPid: string | undefined;
  void boundPersona(sessionId).then((pid) => {
    lastPid = pid;
  });

  watcher
    .on('add', (f) => {
      if (f.match(PERSONA_JSON)) send('personas:list-changed');
    })
    .on('unlink', (f) => {
      if (f.match(PERSONA_JSON)) send('personas:list-changed');
    })
    .on('change', async (f) => {
      if (f !== CONFIG_FILE) {
        // A persona.json edit changes what the list serves (name, voice,
        // avatar), so it invalidates the list too — not just the pet's card.
        // This is the only notifier for an edit that didn't come through the
        // persona IPC: an atomic write surfaces here as `change`, never as
        // add/unlink.
        if (f.match(PERSONA_JSON)) {
          send('personas:detail-changed', { file: f });
          send('personas:list-changed');
        }
        return;
      }
      const pid = await boundPersona(sessionId);
      if (pid !== undefined && pid !== lastPid) {
        lastPid = pid;
        send('session:persona-changed', { sessionId });
      }
    })
    .on('error', (err) => {
      send('persona-watcher:error', { message: (err as Error).message });
    });

  return () => {
    void watcher.close();
  };
}
