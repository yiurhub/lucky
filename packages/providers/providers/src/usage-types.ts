/** Usage-query shapes shared between the provider-source adapter hooks, the
 *  core dispatcher and the console. The wire shape is cc-switch's `UsageResult`
 *  / `UsageData`; the detector, template, default and string tables are what a
 *  provider source extracts from its own app and exposes to the console. */
import type { UsageScript } from '@lucky/settings'

export type { UsageScript }

/** One usage row (cc-switch `UsageData`). */
export interface UsageData {
  planName?: string | null
  extra?: string | null
  isValid?: boolean | null
  invalidMessage?: string | null
  total?: number | null
  used?: number | null
  remaining?: number | null
  unit?: string | null
}

/** The wire shape both the script and the native paths answer with. */
export interface UsageResult {
  success: boolean
  data?: UsageData[]
  error?: string
}

/** Provider fields a usage query reads. */
export interface UsageProvider {
  baseUrl: string
  apiKey: string
}

/** A base-URL matcher from a provider source's own detection table. */
export interface UsageDetector {
  id: string
  label: string
  pattern: { source: string; flags: string } | null
  enabledByDefault?: boolean
}

/** One usage-query template a provider source exposes to the console. */
export interface UsageTemplate {
  type: string
  /** The source's own template key (its enum member name). */
  key: string
  label: string
  code: string
  /** True when the host answers the template natively instead of running `code`. */
  native: boolean
  /** True for the freeform template whose request URL is not pinned to baseUrl. */
  freeform: boolean
}

/** Client-facing usage-query configuration and display vocabulary. */
export interface ProviderUsageConfig {
  templates: UsageTemplate[]
  defaults: Partial<UsageScript>
  codingPlans: UsageDetector[]
  balances: UsageDetector[]
  /** Template ids the source seeds for a detected coding plan / balance host. */
  codingPlanTemplate?: string
  balanceTemplate?: string
  /** Flat translation strings keyed by cc-switch's dotted key path. */
  strings: Record<string, string>
  /** Tier name → label resolved from the source's own display map. */
  tierLabels: Record<string, string>
}
