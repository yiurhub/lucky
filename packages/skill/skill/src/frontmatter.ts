/** `SKILL.md` frontmatter, parsed by dsh's provider rules — the first line
 *  must be exactly `---`, the block is real YAML, and the closing delimiter
 *  is a line of its own. Kept apart from the hub so bundle preview and the
 *  installed-skill toggle split a file the same way the provider does. */
import { parse as parseYaml } from 'yaml'

/** Frontmatter split. A file without frontmatter, or with malformed YAML,
 *  yields `data: null` and the whole file as the body — a legitimate skill is
 *  never dropped for it. */
export function parseSkillFrontmatter(content: string): {
  data: Record<string, unknown> | null
  body: string
} {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/)
  if (!m) return { data: null, body: content.trim() }
  let parsed: unknown
  try {
    parsed = parseYaml(m[1])
  } catch {
    return { data: null, body: content.trim() }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { data: null, body: content.trim() }
  }
  return { data: parsed as Record<string, unknown>, body: (m[2] || '').trim() }
}

/** A non-empty string field, or `undefined`. */
export function stringField(data: Record<string, unknown> | null, key: string): string | undefined {
  const v = data?.[key]
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}
