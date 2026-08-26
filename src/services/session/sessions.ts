/** Backward-compat shim: the canonical module is now `services/session/`.
 *  External imports of `@/services/sessions.js` continue to resolve to the
 *  same surface. New code should import from `@/services/session/index.js`
 *  (or specific submodules) directly. */
export * from '@/services/session/index.js';
