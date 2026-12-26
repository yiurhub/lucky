/** Usage-query shapes shared between the provider-source adapter hooks, the
 *  core dispatcher and the console. The wire shape is cc-switch's `UsageResult`
 *  / `UsageData`; the detector, template, default and string tables are what a
 *  provider source extracts from its own app and exposes to the console. */
import type { AgentProviderUsageResult, AgentProviderUsageRow } from '@lucky/agent-contract'
import type { UsageScript } from '@lucky/settings'

export type { UsageScript }

/** One usage row (the contract's engine-neutral usage shape). */
export type UsageData = AgentProviderUsageRow

/** The wire shape both the script and the native paths answer with. */
export type UsageResult = AgentProviderUsageResult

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
