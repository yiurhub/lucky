// Skills / MCP / Tools render the plugin-market row card, so a single pitch
// seeds the AdaptiveGridSkeleton for all three — and it is the card's own
// height (`--hit-card-h`), or the list would jump the moment the real rows
// replace the skeleton.
export const CARD_ROW_PX = 120

/** The providers list is the taller one: a row carries the provider's model
 *  groups on top of its identity, so it seeds and sizes its own pitch. */
export const PROVIDER_ROW_PX = 176

// Entrance stagger shared by every hit-list surface — the three installed
// lists, the hub hits above them, and the skeleton that stands in for
// them — so the whole page rises on one rhythm.
export const ROW_STAGGER_MS = 50

/** `--row-delay` for the i-th row; the cap keeps a long list from waiting
 *  out a stale queue. */
export const rowDelay = (i: number): string => `${Math.min(i, 8) * ROW_STAGGER_MS}ms`

// Icon-chip initial shared by every hit-card row (search hits + the
// installed lists).
export function tileInitial(name: string): string {
  const ch = name.trim().charAt(0)
  return (ch || '?').toUpperCase()
}

export interface CatalogHit {
  providerId: string
  providerName: string
  baseUrl: string
  api: string
  icon?: string
  /** Absolute URL of a source-served icon (cc-switch), resolved by the API layer. */
  iconUrl?: string
  iconColor?: string
  category?: string
  websiteUrl?: string
  model: {
    id: string
    name: string
    input: string[]
    output?: string[]
    cost?: { input: number; output: number; cacheRead: number; cacheWrite: number }
    contextWindow?: number
    maxTokens?: number
    toolCall: boolean
  }
}

/** Host of a URL for compact link labels; raw string on parse failure. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** Frontmatter → single-line dl rows; nested values stringify with a trailing …. */
export function frontmatterRows(props: Record<string, unknown>): Array<[string, string]> {
  return Object.entries(props).map(([k, v]) => {
    const stringify = JSON.stringify as (value: unknown) => string | undefined
    const s = typeof v === 'string' ? v : (stringify(v) ?? String(v))
    return [k, s.length > 80 ? s.slice(0, 77) + '…' : s]
  })
}
