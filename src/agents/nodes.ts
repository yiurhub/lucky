/** Backward-compat shim: the canonical module is now `agents/graph/`.
 *  External imports of `@/agents/nodes.js` continue to resolve to the
 *  same surface. New code should import from `@/agents/graph/index.js`
 *  (or specific submodules) directly. */
export * from "@/agents/graph/index.js";