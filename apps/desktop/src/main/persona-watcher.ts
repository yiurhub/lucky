import { join } from 'node:path';
import chokidar from 'chokidar';
import type { BrowserWindow } from 'electron';
import { PATHS } from './lucky-paths.js';

const PERSONA_JSON = /[/\\][^/\\]+[/\\]persona\.json$/;

export function startPersonaWatcher(win: BrowserWindow, sessionId: string): () => void {
  const sessionFile = PATHS.session(sessionId);
  const watcher = chokidar.watch([join(PATHS.characters, '**/persona.json'), sessionFile], {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 150 },
  });

  const send = (channel: string, payload?: unknown): void => {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  };

  watcher
    .on('add', (f) => {
      if (f.match(PERSONA_JSON)) send('personas:list-changed');
    })
    .on('unlink', (f) => {
      if (f.match(PERSONA_JSON)) send('personas:list-changed');
    })
    .on('change', (f) => {
      if (f === sessionFile) send('session:persona-changed', { sessionId });
      else if (f.match(PERSONA_JSON)) send('personas:detail-changed', { file: f });
    })
    .on('error', (err) => {
      send('persona-watcher:error', { message: (err as Error).message });
    });

  return () => {
    void watcher.close();
  };
}
