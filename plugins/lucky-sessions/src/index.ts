/**
 * dsh adapter for the engine-neutral session console seam (`ctx.sessionConsole`).
 *
 * dsh owns the durable session log: headers, `session/title` events, the
 * model-selection projection and the token meter all live in its session
 * store. This plugin publishes lucky's existing log facade as
 * `AgentSessionConsoleService`, so the sessions page's routes talk to one
 * shape instead of dsh internals, and another agent adapter can implement the
 * same seam over its own store.
 */

import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import type { AgentSessionConsoleService } from '@lucky/agent-contract'
import {
  clearSessionCwd,
  createSession,
  deleteSession,
  getOrCreateSession,
  getSession,
  isDeleted,
  listSessionIds,
  listSessions,
  listSessionsLight,
  patchSession,
  resetSession,
  setSessionCwd,
  setSessionEffort,
  setSessionModel,
  setSessionTitle,
} from '@lucky/dsh-core/session-config.js'
import {
  cachedFirstPrompt,
  deleteSessionMessage,
  loadArchivedMessagePage,
  loadArchivedMessages,
  replaceSessionMessage,
  truncateSessionFromMessage,
} from '@lucky/dsh-core/session-messages.js'
import { computeSessionStats, sessionReasoning, sessionViews } from '@lucky/dsh-core/session-stats.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import { migrateEffortDomain } from './effort-migration.js'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-sessions'

/** The dsh services the log facade reads; apply after they are mounted. */
export const inject = ['sessions', 'sessionController', 'sessionPersistence', 'sessionProjections'] as const

class DshSessions extends Service implements AgentSessionConsoleService {
  constructor(ctx: Context) {
    super(ctx, 'sessionConsole')
  }

  list(options: { light: boolean }): Promise<unknown[]> {
    return options.light ? listSessionsLight() : listSessions()
  }

  ids(): Promise<string[]> {
    return listSessionIds()
  }

  get(id: string): Promise<unknown> {
    return getSession(id)
  }

  create(request: { id?: string; persona?: string; model?: string; cwd?: string }): Promise<unknown> {
    return createSession(request.id ?? '', request.persona, request.model, request.cwd)
  }

  getOrCreate(id: string): Promise<unknown> {
    return getOrCreateSession(id)
  }

  setCwd(id: string, cwd: string): Promise<boolean> {
    return setSessionCwd(id, cwd)
  }

  clearCwd(id: string): Promise<boolean> {
    return clearSessionCwd(id)
  }

  setTitle(id: string, title: string | null): Promise<boolean> {
    return setSessionTitle(id, title)
  }

  patch(id: string, patch: Record<string, unknown>): Promise<boolean> {
    return patchSession(id, patch)
  }

  remove(id: string, caller: string): Promise<boolean> {
    return deleteSession(id, caller as Parameters<typeof deleteSession>[1])
  }

  reset(id: string): Promise<boolean> {
    return resetSession(id)
  }

  isDeleted(id: string): Promise<boolean> {
    return isDeleted(id)
  }

  setModel(id: string, modelId: string): Promise<boolean> {
    return setSessionModel(id, modelId)
  }

  setEffort(id: string, effort: string): Promise<boolean> {
    return setSessionEffort(id, effort)
  }

  views(id: string): Promise<unknown> {
    return sessionViews(id)
  }

  stats(id: string, views?: unknown): Promise<unknown> {
    return computeSessionStats(id, views as Awaited<ReturnType<typeof sessionViews>> | undefined)
  }

  reasoning(modelId?: string): Promise<unknown> {
    return sessionReasoning(modelId)
  }

  firstPrompt(id: string): Promise<string> {
    return cachedFirstPrompt(id)
  }

  archivedMessages(id: string, options?: { inflate?: boolean }): Promise<unknown[]> {
    return loadArchivedMessages(id, options)
  }

  archivedMessagePage(
    id: string,
    options: { limit: number; before?: string; anchorMessageId?: string; compact?: boolean },
  ): ReturnType<AgentSessionConsoleService['archivedMessagePage']> {
    return loadArchivedMessagePage(id, options)
  }

  deleteMessage(id: string, messageId: string): Promise<boolean> {
    return deleteSessionMessage(id, messageId)
  }

  truncateFromMessage(id: string, messageId: string): Promise<boolean> {
    return truncateSessionFromMessage(id, messageId)
  }

  replaceMessage(id: string, messageId: string, content: string): Promise<boolean> {
    return replaceSessionMessage(id, messageId, { content })
  }
}

/** Plugin apply function — publishes the dsh-backed session console service. */
export function apply(ctx: Context): void {
  ctx.effect(() => {
    new DshSessions(ctx)
    return () => {}
  }, 'lucky-sessions.apply()')
  // One-shot legacy migration: the retired lucky-effort plugin's stored levels
  // fold into each session's request/header binding, then its unit is dropped.
  // It belongs to the dsh integration because both ends are dsh storage.
  void migrateEffortDomain().catch((e: unknown) => {
    ctx.logger.warn(`lucky-sessions: effort migration failed: ${errorMessage(e)}`)
  })
}
