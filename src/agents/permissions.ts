/** Backward-compat shim: every external import of `@/agents/permissions.js`
 *  now resolves to the canonical `utils/permissions/` module. Old imports
 *  remain functional during the 1:1 refactor; new code should use the
 *  utils/ path directly. */
export * from "@/utils/permissions/index.js";