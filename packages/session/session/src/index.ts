/** The session surface: the dsh session log facade (`config`/`messages`/`stats`)
 *  plus the pure-data contract every tree shares — shapes, zod schemas and the
 *  token counter. One package: a capability owns its contract. */
export * from './types.js'
export * from './token.js'
export {
  createSession,
  getSession,
  listSessionsLight,
  isDeleted,
  getSessionCwd,
  setSessionCwd,
  clearSessionCwd,
  listSessions,
  getOrCreateSession,
  deleteSession,
  forgetSession,
  forgetMissingSessions,
  listSessionIds,
  resetSession,
  setSessionModel,
  setSessionEffort,
  setSessionTitle,
  patchSession,
  invalidateCacheFor,
} from './config.js'
export {
  loadFullMessages,
  loadAllHistoricalMessages,
  loadArchivedMessages,
  loadArchivedMessagePage,
  sliceMessagePage,
  deleteSessionMessage,
  truncateSessionFromMessage,
  replaceSessionMessage,
  getFirstUserPrompt,
  cachedFirstPrompt,
  forgetFirstPrompt,
} from './messages.js'
export { computeSessionStats, sessionReasoning, sessionViews } from './stats.js'
export { setActiveSession, getActiveSession, getActiveSessionId } from './active.js'
