/** One shared `{{name}}` template engine for every editor and runtime consumer:
 *  sources parse once into parts (compiled results cached by source), then
 *  render as a string or as a typed JSON tree. `\{{`, `\}}` and `\\` escape literals. */

export type TemplateVars = Record<string, unknown>

export type TemplatePart =
  | { readonly kind: 'literal'; readonly value: string }
  | { readonly kind: 'placeholder'; readonly name: string; readonly start: number; readonly end: number }

export interface CompiledTemplate {
  readonly source: string
  readonly parts: readonly TemplatePart[]
}

export type TemplateDiagnosticCode = 'unclosed' | 'invalid'

export interface TemplateDiagnostic {
  readonly code: TemplateDiagnosticCode
  /** 0-based character offset in the template source. */
  readonly position: number
  /** Offending source text — the unclosed fragment or malformed placeholder. */
  readonly detail: string
  /** English message for logs and thrown errors. */
  readonly message: string
}

export interface TemplateTreeDiagnostic extends TemplateDiagnostic {
  /** Dot-separated key path of the offending string inside the JSON tree. */
  readonly path: string
}

export type MissingVariable = 'error' | 'empty' | 'leave'

export interface RenderOptions {
  /** Behaviour for an absent or undefined variable; defaults to `error`. */
  readonly missing?: MissingVariable
}

/** Thrown by `compileTemplate` / strict rendering; carries the diagnostic. */
export class TemplateSyntaxError extends Error {
  readonly diagnostic: TemplateDiagnostic

  constructor(diagnostic: TemplateDiagnostic) {
    super(diagnostic.message)
    this.name = 'TemplateSyntaxError'
    this.diagnostic = diagnostic
  }

  get position(): number {
    return this.diagnostic.position
  }
}

const PLACEHOLDER_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u
/** Bound on cached parses: editors re-validate on every keystroke and drafts
 *  must not grow the map without limit. */
const CACHE_LIMIT = 256

type ParseResult =
  | { readonly ok: true; readonly template: CompiledTemplate }
  | { readonly ok: false; readonly diagnostic: TemplateDiagnostic }

const cache = new Map<string, ParseResult>()

function parseSource(source: string): ParseResult {
  const parts: TemplatePart[] = []
  let literal = ''
  const flush = (): void => {
    if (literal === '') return
    parts.push({ kind: 'literal', value: literal })
    literal = ''
  }
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === '\\' && i + 1 < source.length) {
      const next = source[i + 1]
      if (next === '{' || next === '}' || next === '\\') {
        literal += next
        i += 2
        continue
      }
    }
    if (ch === '{' && source[i + 1] === '{') {
      const end = source.indexOf('}}', i + 2)
      if (end < 0) {
        return {
          ok: false,
          diagnostic: {
            code: 'unclosed',
            position: i,
            detail: source.slice(i),
            message: `Unclosed template placeholder at position ${i}`,
          },
        }
      }
      const raw = source.slice(i, end + 2)
      const name = source.slice(i + 2, end).trim()
      if (!PLACEHOLDER_NAME.test(name)) {
        return {
          ok: false,
          diagnostic: {
            code: 'invalid',
            position: i,
            detail: raw,
            message: `Invalid template placeholder "${raw}" at position ${i}`,
          },
        }
      }
      flush()
      parts.push({ kind: 'placeholder', name, start: i, end: end + 2 })
      i = end + 2
      continue
    }
    literal += ch
    i += 1
  }
  flush()
  return { ok: true, template: { source, parts } }
}

function parseCached(source: string): ParseResult {
  const hit = cache.get(source)
  if (hit !== undefined) return hit
  const result = parseSource(source)
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(source, result)
  return result
}

/** Parse a template source into immutable parts; malformed syntax throws. */
export function compileTemplate(source: string): CompiledTemplate {
  const result = parseCached(source)
  if (!result.ok) throw new TemplateSyntaxError(result.diagnostic)
  return result.template
}

/** Non-throwing syntax check for editor diagnostics; null when source parses. */
export function validateTemplate(source: string): TemplateDiagnostic | null {
  const result = parseCached(source)
  return result.ok ? null : result.diagnostic
}

function visitTemplateTree(value: unknown, path: string): TemplateTreeDiagnostic | null {
  if (typeof value === 'string') {
    const diagnostic = validateTemplate(value)
    return diagnostic === null ? null : { ...diagnostic, path }
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = visitTemplateTree(value[index], path === '' ? String(index) : `${path}.${index}`)
      if (found !== null) return found
    }
    return null
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      const found = visitTemplateTree(child, path === '' ? key : `${path}.${key}`)
      if (found !== null) return found
    }
  }
  return null
}

/** First syntax diagnostic in any string leaf of a JSON-like template tree. */
export function validateTemplateTree(template: unknown): TemplateTreeDiagnostic | null {
  return visitTemplateTree(template, '')
}

function stringifyValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  if (value === null) return 'null'
  return JSON.stringify(value)
}

/** Render a compiled or source template to a string. */
export function renderTemplate(
  template: string | CompiledTemplate,
  vars: TemplateVars,
  options: RenderOptions = {},
): string {
  const compiled = typeof template === 'string' ? compileTemplate(template) : template
  const missing = options.missing ?? 'error'
  let out = ''
  for (const part of compiled.parts) {
    if (part.kind === 'literal') {
      out += part.value
      continue
    }
    const value = vars[part.name]
    const present = Object.prototype.hasOwnProperty.call(vars, part.name) && value !== undefined
    if (present) {
      out += stringifyValue(value)
    } else if (missing === 'error') {
      throw new Error(`Template variable "${part.name}" is missing`)
    } else if (missing === 'leave') {
      out += compiled.source.slice(part.start, part.end)
    }
  }
  return out
}

/** Typed JSON-tree rendering: a whole-string placeholder keeps the variable's
 *  JSON type, embedded placeholders stringify, missing variables throw. */
export function substituteTemplate(template: unknown, vars: TemplateVars): unknown {
  if (typeof template === 'string') {
    const compiled = compileTemplate(template)
    const [first] = compiled.parts
    if (compiled.parts.length === 1 && first.kind === 'placeholder') {
      if (!Object.prototype.hasOwnProperty.call(vars, first.name) || vars[first.name] === undefined) {
        throw new Error(`Template variable "${first.name}" is missing`)
      }
      return vars[first.name]
    }
    return renderTemplate(compiled, vars)
  }
  if (Array.isArray(template)) return template.map(item => substituteTemplate(item, vars))
  if (template !== null && typeof template === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(template)) out[key] = substituteTemplate(value, vars)
    return out
  }
  return template
}
