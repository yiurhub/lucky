/** Backward-compat shim: the canonical module is now `agents/checkpoint/`.
 *  External imports of `@/agents/checkpoint.js` continue to resolve to the
 *  same surface. New code should import from `@/agents/checkpoint/index.js`
 *  (or specific submodules) directly. */
export * from "@/agents/checkpoint/index.js";