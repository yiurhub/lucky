// Session search tool (cold recall). Full-text search the persisted
// conversation archive (FTS5-indexed checkpoints.db). NOT the same as
// memory_search (which hits the mem0 vector store for curated facts).
// session_search returns raw transcript hits — use it when the user
// references a past conversation by topic, phrase, or partial quote and
// the current checkpoint doesn't have what you need.
import { z } from 'zod';
import { lcTool, ToolMeta } from '@/agents/core/tool.js';

/** Resolve a `date` ("today" / "yesterday" / "2026-07-10") to a ms-epoch
 *  [start, start+24h) range for that calendar day. Day bounds are local so
 *  the user's 'yesterday' tracks their timezone, not UTC; created_at is
 *  stored as Date.now() (UTC ms) so the comparison holds. */
function resolveTimeRange(date: string | undefined): { sinceMs?: number; untilMs?: number } {
  if (!date) return {};
  const dayMs = 86_400_000;
  const localMidnight = (y: number, m0: number, d: number): number => new Date(y, m0, d).getTime();
  const startOfToday = (): number => {
    const n = new Date();
    return localMidnight(n.getFullYear(), n.getMonth(), n.getDate());
  };
  const s = date.trim().toLowerCase();
  let start: number | undefined;
  if (s === 'today') start = startOfToday();
  else if (s === 'yesterday') start = startOfToday() - dayMs;
  else {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
    if (m) start = localMidnight(+m[1], +m[2] - 1, +m[3]);
  }
  return start !== undefined ? { sinceMs: start, untilMs: start + dayMs } : {};
}

/** LLM-facing role names (Hermes `session_search` parity: user/assistant/tool)
 *  mapped to the literal `role` values stored in messages_fts — LangChain
 *  message `.type` lowercased. SystemMessage never reaches the FTS index, so
 *  it has no mapping. The default omits tool output (large, rarely what the
 *  caller wants); pass role_filter="tool" to opt in. */
const ROLE_ALIASES: Record<string, string> = {
  user: 'human',
  human: 'human',
  assistant: 'ai',
  ai: 'ai',
  tool: 'tool',
};
function resolveRoles(filter?: string): string[] {
  if (!filter || !filter.trim()) return ['human', 'ai'];
  const mapped = filter
    .split(',')
    .map((s) => ROLE_ALIASES[s.trim().toLowerCase()] ?? null)
    .filter((r): r is string => r !== null);
  return mapped.length ? Array.from(new Set(mapped)) : ['human', 'ai'];
}

export const sessionSearchTool = ToolMeta({ displayKeys: ['query'], readOnly: true })(
  lcTool(
    async (
      {
        query,
        role_filter,
        date,
        limit,
        scope,
      }: { query?: string; role_filter?: string; date?: string; limit?: number; scope?: 'active' | 'all' },
      config?: any
    ) => {
      try {
        const { searchFts } = await import('@/agents/checkpoint/index.js');
        const sid = config?.configurable?.sessionId;
        // DISCOVERY mode (scope:"all") searches EVERY session's archive
        // (Hermes session_search DISCOVERY parity) — use it when the user
        // references something from a past/different conversation. Default
        // "active" scopes to the current session only.
        const threadIds = scope === 'all' ? undefined : sid ? [sid] : undefined;
        const { sinceMs, untilMs } = resolveTimeRange(date);
        const hits = searchFts({
          query,
          threadIds,
          roles: resolveRoles(role_filter),
          since: sinceMs,
          until: untilMs,
          limit: limit ?? 10,
        });
        if (hits.length === 0) {
          const when = sinceMs || untilMs ? ' on that day' : '';
          return query ? `No matches for "${query}"${when}.` : `No messages found${when}.`;
        }
        // Format: one line per hit, newest first. Snippets bounded at 120
        // chars to keep the LLM's parse cost predictable on long archives.
        // A compaction-summary hit is flagged so the caller knows it's a
        // condensed recap, not verbatim — the original turns it summarised
        // are still individually searchable (the archive is never pruned).
        return hits
          .map((h, i) => {
            const ts = new Date(h.created_at).toISOString().slice(0, 19).replace('T', ' ');
            const isSummary = h.snippet.startsWith('[CONTEXT COMPACTION');
            const cap = isSummary ? 280 : 120;
            const snip = h.snippet.length > cap ? `${h.snippet.slice(0, cap)  }...` : h.snippet;
            const tag = isSummary ? ' ⟨compaction summary⟩' : '';
            return `[${i + 1}] ${ts} ${h.role}${tag} (${h.thread_id}): ${snip}`;
          })
          .join('\n');
      } catch (e) {
        return `session_search error: ${(e as Error).message}`;
      }
    },
    {
      name: 'session_search',
      description:
        'Full-text search the archived conversation history, optionally bounded to a calendar day. ' +
        'Use this when the user references a past turn by topic, phrase, partial quote, OR by when it ' +
        "happened ('yesterday', 'what did I do on July 10'). Returns up to N hits with timestamp + role + " +
        'snippet. For a time-based lookup with no specific phrase, leave `query` empty and pass `date`. ' +
        'Set scope="all" to search across ALL sessions (DISCOVERY) when the reference is from a different/' +
        'past conversation; default "active" searches only the current session. ' +
        'Unlike memory_search (semantic mem0 store for curated facts), session_search is a verbatim ' +
        'transcript lookup — fast, exact, and cold.',
      schema: z.object({
        query: z
          .string()
          .optional()
          .describe(
            "Full-text search query. Tokens are prefix-matched (so 'lucky' matches 'luckyChar'). Omit for a pure day-based lookup (pass date)."
          ),
        date: z
          .string()
          .optional()
          .describe(
            "A calendar day to search: 'today', 'yesterday', or an ISO date like '2026-07-10'. Expands to that full local day."
          ),
        role_filter: z
          .string()
          .optional()
          .describe(
            "Optional comma-separated roles to include. Defaults to 'user,assistant' (tool output is usually noise). " +
              "Pass 'user,assistant,tool' to include tool output, or 'tool' to search tool output only."
          ),
        scope: z
          .enum(['active', 'all'])
          .optional()
          .describe(
            '"active" (default) searches only the current session; "all" (DISCOVERY) searches every session\'s archive.'
          ),
        limit: z.number().int().positive().max(50).optional().describe('Max hits to return (default 10).'),
      }),
    }
  )
);
