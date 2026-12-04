/** The engine-neutral session surface: lucky's shared shapes, the zod schema,
 *  the token counter, the path helper and the process-level active-session
 *  flag. The engine's session log and its folds live in the connected agent's
 *  adapter (`@lucky/dsh-core` for dsh) and reach lucky only through
 *  `AgentSessionConsoleService`. */
export * from './types.js'
export * from './token.js'
export { resolveSessionCwd } from './cwd.js'
export { forgetMissingSessions, pruneSessionKeys } from './bindings.js'
export { setActiveSession, getActiveSessionId } from './active.js'
