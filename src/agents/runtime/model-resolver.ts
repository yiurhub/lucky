/** Resolve the model id the chat pipeline should use for a given session.
 *  Strict priority: the session's own `config.model` (set via the
 *  Providers page) wins; falls back to `Config.defaults.model.primary`
 *  (the user-configured global default) only when the session has no
 *  model of its own or no session id is supplied at all.
 *
 *  Extracted from `src/agents/index.ts::createLLM` so the priority rule
 *  (Task 2 of the /loop contract) is unit-testable in isolation — every
 *  chat path goes through this function, and the test confirms the
 *  precedence holds across the four meaningful cases (no session,
 *  session w/o model, session w/ model, session missing). */

export interface SessionLike {
  config: { model: string };
}

/** Read-only view of SessionConfig — we only touch `config.model`, so
 *  callers can pass a narrower type if they have one. */
type SessionReader = SessionLike | null;

export async function resolveModelId(
  sessionId: string | undefined,
  primary: string,
  getSession: (sid: string) => Promise<SessionReader>,
): Promise<string> {
  if (!sessionId) return primary;
  const session = await getSession(sessionId);
  // Session is unknown → fall back. Session exists but its `model` is
  // empty / unset → also fall back. Otherwise the session wins.
  return session?.config?.model || primary;
}
