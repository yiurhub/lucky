/** Values a request-body template interpolates at synthesis time. */
export type TemplateVars = Record<string, unknown>

interface LiteralPart {
  readonly literal: string
}

interface PlaceholderPart {
  readonly name: string
}

type TemplatePart = LiteralPart | PlaceholderPart

const PLACEHOLDER_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u

function parseTemplate(source: string): TemplatePart[] {
  const parts: TemplatePart[] = []
  let literal = ''
  const flush = (): void => {
    if (literal) {
      parts.push({ literal })
      literal = ''
    }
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
      if (end < 0) throw new Error(`Unclosed template placeholder in "${source}"`)
      const name = source.slice(i + 2, end).trim()
      if (!PLACEHOLDER_NAME.test(name)) {
        throw new Error(`Invalid template placeholder "${source.slice(i, end + 2)}"`)
      }
      flush()
      parts.push({ name })
      i = end + 2
      continue
    }
    literal += ch
    i++
  }
  flush()
  return parts
}

function lookup(vars: TemplateVars, name: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(vars, name) || vars[name] === undefined) {
    throw new Error(`Template variable "${name}" is missing`)
  }
  return vars[name]
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  if (value === null) return 'null'
  return JSON.stringify(value)
}

/**
 * Interpolate `{{name}}` placeholders in a JSON tree. A whole-string placeholder
 * keeps the variable's JSON type; one embedded in a longer string is
 * stringified. `\{{`, `\}}` and `\\` escape literal braces and backslash.
 */
export function substituteTemplate(template: unknown, vars: TemplateVars): unknown {
  if (typeof template === 'string') {
    const parts = parseTemplate(template)
    if (parts.length === 1 && 'name' in parts[0]) return lookup(vars, parts[0].name)
    return parts.map(part => ('literal' in part ? part.literal : stringify(lookup(vars, part.name)))).join('')
  }
  if (Array.isArray(template)) return template.map(item => substituteTemplate(item, vars))
  if (template !== null && typeof template === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(template)) out[key] = substituteTemplate(value, vars)
    return out
  }
  return template
}
