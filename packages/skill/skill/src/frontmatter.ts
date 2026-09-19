/** `SKILL.md` frontmatter, parsed by dsh's own rules — the first line must be
 *  exactly `---`, the block is real YAML, and the closing delimiter is a line
 *  of its own (the provider's `parseSkillFile`). Kept apart from the skills
 *  service so the rules can be exercised without its logger and store. */
import { isSkillName } from '@deepseek-ai/dsh-skill'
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
    parsed = parseYaml(m[1] ?? '')
  } catch {
    return { data: null, body: content.trim() }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { data: null, body: content.trim() }
  }
  return { data: parsed as Record<string, unknown>, body: (m[2] ?? '').trim() }
}

/** A non-empty string field, or `undefined`. */
export function stringField(data: Record<string, unknown> | null, key: string): string | undefined {
  const v = data?.[key]
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

/** First non-empty, non-heading markdown line — the fallback description when
 *  frontmatter omits one (CC loadSkillsDir tolerance: a valid skill without a
 *  description shouldn't be silently dropped). */
export function firstMarkdownLine(md: string): string {
  const first = md
    .split('\n')
    .map(l => l.trim())
    .find(l => l && !l.startsWith('#'))
  return (first ?? '').slice(0, 120)
}

/** Lenient SKILL.md parse — CC `loadSkillsDir` tolerance. A missing or
 *  unparseable field falls back: name from the dir name, description from the
 *  first markdown line, rather than dropping the skill. */
export function parseSkillLenient(
  content: string,
  fallbackName: string,
): { name: string; description: string; body: string; data: Record<string, unknown> | null } {
  const { data, body } = parseSkillFrontmatter(content)
  return {
    name: stringField(data, 'name') ?? fallbackName,
    description: stringField(data, 'description') ?? firstMarkdownLine(body),
    body,
    data,
  }
}

/** The frontmatter problems dsh's filesystem provider would skip a file for —
 *  missing fields, or a name outside the addressable grammar. */
export function frontmatterErrors(content: string): string[] {
  const { data } = parseSkillFrontmatter(content)
  if (!data) return ['missing YAML frontmatter']
  const errors: string[] = []
  const name = stringField(data, 'name')
  if (!name) errors.push('frontmatter requires name')
  else if (!isSkillName(name)) errors.push(`invalid skill name "${name}"`)
  if (!stringField(data, 'description')) errors.push('frontmatter requires description')
  return errors
}

/** Whether a skill's frontmatter switches model invocation off — dsh's own
 *  `disable-model-invocation` key, the only switch the provider honors, so a
 *  skill toggled here reads the same on every surface. The value ladder is
 *  dsh's (`frontmatterBoolean`). */
export function invocationDisabled(data: Record<string, unknown> | null): boolean {
  const v = data?.['disable-model-invocation']
  return v === true || v === 1 || v === '1' || v === 'true' || v === 'yes' || v === 'on'
}
