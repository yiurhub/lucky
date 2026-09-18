/** The config contract, in one place: the Zod schemas every lucky surface
 *  validates against (`schemas.ts`) and the default document built from them
 *  (`defaults.ts`). Consumed as `@lucky/settings` by the backend, the desktop
 *  and the dsh plugins, so a config shape reads the same wherever it is written
 *  or drawn.
 *
 *  The node-side half — the store that loads, watches and hot-reloads
 *  `~/.lucky/config.json`, the file engine and the `.env` reader — is NOT
 *  re-exported here: a browser consumer (the desktop renderer) imports this
 *  barrel for values, and a barrel that reaches `node:fs`/`node:os` cannot be
 *  bundled. Import those by subpath (`@lucky/settings/store.js`,
 *  `/engine.js`, `/env.js`); the lucky-home path helper lives in
 *  `@lucky/home-paths`. */
export * from './schemas.js';
export * from './defaults.js';
