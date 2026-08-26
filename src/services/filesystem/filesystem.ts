/** Backward-compat shim: the canonical module is now `services/filesystem/`.
 *  External imports of `@/services/filesystem.js` continue to resolve to the
 *  same surface. `initFilesystem` was removed (lazy on-demand snapshot
 *  creation); old call sites are no-ops. */
export * from '@/services/filesystem/index.js';
