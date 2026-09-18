/** The config contract, in one place: the Zod schemas every lucky surface
 *  validates against (`schemas.ts`) and the default document + lucky-home
 *  paths built from them (`defaults.ts`), and the store that loads, watches and
 *  hot-reloads `~/.lucky/config.json` (`store.ts` + engine/env/migrations).
 *  Consumed as `@lucky/config-core` by the backend, the desktop and the dsh
 *  plugins — one owner, so a config shape reads the same wherever it is written
 *  or drawn, and one process holds one loaded document. */
export * from './schemas.js';
export * from './defaults.js';
export * from './store.js';
export * from './engine.js';
export * from './env.js';
export * from './migrations.js';
