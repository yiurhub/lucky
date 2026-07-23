/** Backward-compat shim: the canonical module is now `agents/query/`.
 *  External imports of `@/agents/loop.js` continue to resolve to the same
 *  surface. New code should import from `@/agents/query/index.js`
 *  (or specific submodules) directly. */
export * from "@/agents/query/index.js";