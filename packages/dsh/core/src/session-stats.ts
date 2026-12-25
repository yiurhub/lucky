/** Aggregate stats for a session. Single place that reads the model cost table
 *  + dsh's own usage projections. Cached on the dsh log version so repeated
 *  polls are free. */
import type { LlmModelReasoningInfo } from '@deepseek-ai/dsh-llm'
import type { SessionMessage, SessionStats } from '@lucky/session'
import { getSession, splitModelId } from './session-config.js'
import { dshLogVersion, dshSessionViews, dshTrajectoryKinds } from './read.js'
import { getEffectiveModelConfig, getGlobalDefaultModel } from '@lucky/providers'
import { getAgentContext, isAgentRuntimeReady } from '@lucky/agent-runtime'

/** Structural face of the host's llm facility (dsh types it generically). */
interface LlmFace {
  resolveModelInfo(p: string, m: string): Promise<{ reasoning?: LlmModelReasoningInfo }>
  resolveCallConfig(c: { provider: string; model: string; reasoningEffort?: unknown }): Promise<{
    reasoningEffort?: string
  }>
}

/** The bound model's dsh-native effort vocabulary (`ctx.llm.resolveModelInfo`
 *  reasoning block) — the levels the console effort slider offers. An absent
 *  `defaultEffort` is materialized through the same call-config resolution the
 *  request path uses, so the UI can show the model-default node's dsh name.
 *  An empty modelId follows the global default. Null when the host is down,
 *  the route doesn't resolve, or the model exposes no reasoning metadata. */
export async function sessionReasoning(modelId?: string): Promise<LlmModelReasoningInfo | null> {
  try {
    if (!isAgentRuntimeReady()) return null
    const route = await splitModelId(modelId || getGlobalDefaultModel())
    if (!route.model) return null
    const ctx = await getAgentContext()
    const llm = (ctx as unknown as { llm?: LlmFace }).llm
    if (!llm) return null
    const info = await llm.resolveModelInfo(route.provider, route.model)
    if (!info.reasoning?.efforts.length) return null
    const reasoning = { ...info.reasoning }
    if (!reasoning.defaultEffort) {
      const { ReasoningEffortId } = await import('@deepseek-ai/dsh-llm')
      const resolved = await llm.resolveCallConfig(route)
      if (resolved.reasoningEffort && reasoning.efforts.some(e => e.id === resolved.reasoningEffort)) {
        reasoning.defaultEffort = ReasoningEffortId(resolved.reasoningEffort)
      }
    }
    return reasoning
  } catch {
    return null
  }
}

type SessionViews = Awaited<ReturnType<typeof dshSessionViews>>

/** dsh's observation cache holds only five cold sessions; the list route
 *  observes every row, so memoize each observation on the same log version
 *  the stats cache uses. */
const viewsCache = new Map<string, { key: string; value: SessionViews }>()
const viewsInFlight = new Map<string, Promise<SessionViews>>()
const statsCache = new Map<string, { key: string; value: SessionStats | null }>()
/** Concurrent first reads (bind warm + the page's first row) share one fold. */
const statsInFlight = new Map<string, Promise<SessionStats | null>>()

async function observeSessionViews(id: string, version: string | number | null): Promise<SessionViews> {
  const key = String(version ?? 'live')
  const hit = viewsCache.get(id)
  if (hit?.key === key) return hit.value
  const flightKey = `${id}\u0000${key}`
  const inFlight = viewsInFlight.get(flightKey)
  if (inFlight) return await inFlight
  const work = dshSessionViews(id)
  viewsInFlight.set(flightKey, work)
  try {
    const value = await work
    viewsCache.set(id, { key, value })
    return value
  } finally {
    viewsInFlight.delete(flightKey)
  }
}

/** Cached dsh observation for one session. */
export async function sessionViews(id: string): Promise<SessionViews> {
  const version = await dshLogVersion(id).catch(() => null)
  return await observeSessionViews(id, version)
}

/** Aggregate stats for one session. The numbers are dsh's own: the token
 *  meter's provider-reported cumulative usage and its context pressure, plus
 *  the trajectory kind counts — all maintained as events commit, so a session
 *  row or its stats cost one observation instead of a transcript fold. Cached
 *  on the dsh log version so repeated polls are free.
 *
 *  `views` lets a caller that already observed the session hand its
 *  observation in rather than pay for a second one (the session list reads the
 *  same projections to build its rows). */
export async function computeSessionStats(
  id: string,
  views?: Awaited<ReturnType<typeof dshSessionViews>>,
): Promise<SessionStats | null> {
  const session = await getSession(id)
  if (!session) return null
  // The transcript advances with the dsh log — its version is the cache key,
  // along with the effective model: a default-model switch (providers page)
  // must re-resolve reasoning metadata even when the log version stands still.
  // Key-only caching: dsh re-folds the log's projections on every observation
  // (its own persisted checkpoint only shortens the tail), so an entry that
  // expired on the wall clock while the version stood still would re-pay that
  // fold on every read of a page nobody had touched for a while.
  const version = await dshLogVersion(id).catch(() => null)
  const modelId = session.config.model || getGlobalDefaultModel()
  const key = `dsh${version ?? 'live'}:${modelId}`
  const flightKey = `${id}\u0000${key}`
  const cached = statsCache.get(id)
  if (cached?.key === key) return cached.value
  const inFlight = statsInFlight.get(flightKey)
  if (inFlight) return await inFlight
  const work = (async (): Promise<SessionStats | null> => {
    const value = await (async () => {
      // Effective model: a session with an empty model follows the global
      // default, so resolve it the same way resolveModelId does for the LLM.
      const cfg = getEffectiveModelConfig(modelId)
      const observed = views ?? (await observeSessionViews(id, version))
      const totals = observed.tokenUsage
      const pressure = observed.contextPressure
      const contextWindow = pressure?.contextWindow ?? cfg?.model.contextWindow ?? 0
      const maxTokens = cfg?.model.maxTokens ?? 0
      // Prompt-side pressure of the latest request — the numerator dsh's own
      // occupancy display uses.
      const currentTokens = pressure?.projectedTokens ?? pressure?.pressureTokens ?? 0
      const cacheRead = totals?.cacheReadTokens ?? 0
      const cacheWrite = totals?.cacheWriteTokens ?? 0
      const outputTokens = totals?.outputTokens ?? 0
      // True prompt input: uncached + cache traffic. The reported `input` is the
      // billed TOTAL (prompt + output) so the usage ring and
      // /:id/history.totalTokens agree; cost must not charge output at the input
      // rate on top of that.
      const costInputTokens = (totals?.uncachedInputTokens ?? 0) + cacheRead + cacheWrite
      const inputTokens = costInputTokens + outputTokens

      let cost: number | undefined = undefined
      if (costInputTokens > 0) {
        const modelCost = cfg?.model.cost
        if (modelCost) {
          // non-cached input = true input − cache_read (cache_read is a subset
          // of input on OpenAI-compatible providers). Mirrors usage.ts.
          const nonCachedInput = Math.max(0, costInputTokens - cacheRead)
          cost =
            (nonCachedInput * modelCost.input +
              outputTokens * modelCost.output +
              cacheRead * modelCost.cacheRead +
              cacheWrite * modelCost.cacheWrite) /
            1_000_000
        }
      }
      // The distribution the session card charts — dsh's own trajectory kinds
      // over this session's durable records (dsh/read.ts owns the rules).
      const byKind = (await dshTrajectoryKinds(id, version)) ?? {
        system: 0,
        user: 0,
        context: 0,
        compacted: 0,
        message: 0,
        tool: 0,
        subtool: 0,
      }

      return {
        id,
        modelId,
        effort: session.config.effort || 'auto',
        contextWindow,
        maxTokens,
        currentTokens,
        usage: contextWindow > 0 ? currentTokens / contextWindow : 0,
        byKind,
        tokensByRole: { input: inputTokens, output: outputTokens },
        cacheRead,
        cacheWrite,
        cost,
      }
    })()
    statsCache.set(id, { key, value })
    return value
  })()
  statsInFlight.set(flightKey, work)
  try {
    return await work
  } finally {
    statsInFlight.delete(flightKey)
  }
}

/** Sum every assistant message's usage fields. `total` = sum of
 *  `usageTokens` (= provider total_tokens per turn); used by both
 *  stats aggregation and the propagated message written back to the
 *  user session after a delegated run. Returns undefined when no
 *  assistant reported any usage. */
export function aggregateUsage(msgs: SessionMessage[]):
  | {
    input: number
    output: number
    total: number
    cacheRead: number
    cacheWrite: number
    reasoning: number
  }
  | undefined {
  let input = 0,
    output = 0,
    total = 0,
    cacheRead = 0,
    cacheWrite = 0,
    reasoning = 0
  let seen = false
  for (const m of msgs) {
    if (m.role !== 'assistant') continue
    if (typeof m.usageTokens === 'number') {
      total += m.usageTokens
      seen = true
    }
    if (typeof m.inputTokens === 'number') {
      input += m.inputTokens
      seen = true
    }
    if (typeof m.outputTokens === 'number') {
      output += m.outputTokens
      seen = true
    }
    if (typeof m.cacheRead === 'number') {
      cacheRead += m.cacheRead
      seen = true
    }
    if (typeof m.cacheWrite === 'number') {
      cacheWrite += m.cacheWrite
      seen = true
    }
    if (typeof m.reasoningTokens === 'number') {
      reasoning += m.reasoningTokens
      seen = true
    }
  }
  return seen ? { input, output, total, cacheRead, cacheWrite, reasoning } : undefined
}
