import { validateTemplateTree, type TemplateDiagnostic, type TemplateTreeDiagnostic } from '@lucky/util-core/template.js'
import type { Translate } from '@lucky/client-runtime/i18n.js'

export interface PresetInspection {
  /** Parsed preset: undefined when unset, null when the text is not a JSON object. */
  readonly value: Record<string, unknown> | undefined | null
  /** Field count; -1 when the JSON is invalid. */
  readonly fields: number
  readonly diagnostic: TemplateTreeDiagnostic | null
}

/** Parse the preset editor text: undefined = empty, null = not a JSON object. */
export function parsePreset(text: string): Record<string, unknown> | undefined | null {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  try {
    const value = JSON.parse(trimmed) as unknown
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
    return value as Record<string, unknown>
  } catch {
    return null
  }
}

/** Parse and validate one preset: JSON shape, field count and template diagnostics. */
export function inspectPreset(text: string): PresetInspection {
  const value = parsePreset(text)
  if (value === null) return { value, fields: -1, diagnostic: null }
  if (value === undefined) return { value, fields: 0, diagnostic: null }
  return { value, fields: Object.keys(value).length, diagnostic: validateTemplateTree(value) }
}

/** Localized message for a template syntax diagnostic (position is 1-based in copy). */
export function templateDiagnosticText(diagnostic: TemplateDiagnostic, t: Translate): string {
  const position = diagnostic.position + 1
  return diagnostic.code === 'unclosed'
    ? t('template.unclosed', { position })
    : t('template.invalid', { position, detail: diagnostic.detail })
}

/** Preset diagnostic with the offending JSON field path prefixed. */
export function presetDiagnosticText(diagnostic: TemplateTreeDiagnostic, t: Translate): string {
  const message = templateDiagnosticText(diagnostic, t)
  return diagnostic.path === '' ? message : t('preset.syntaxErrorAt', { path: diagnostic.path, message })
}
