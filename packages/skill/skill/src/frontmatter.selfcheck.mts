// Self-check for the SKILL.md frontmatter split — dsh's provider rule
// (line-exact `---` delimiters, YAML via the `yaml` package). Run from
// apps/server:  pnpm selfcheck
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { parseSkillFrontmatter } = await import('@lucky/skill/frontmatter.js')

void test('a frontmatter block splits into data and body', () => {
  const { data, body } = parseSkillFrontmatter('---\nname: pdf\ndescription: Work with PDFs\n---\n\n# Steps\n')
  assert.equal(data?.name, 'pdf')
  assert.equal(data?.description, 'Work with PDFs')
  assert.equal(body, '# Steps')
})

void test('a folded scalar keeps its paragraph', () => {
  const { data } = parseSkillFrontmatter('---\nname: pdf\ndescription: >\n  one\n  two\n---\nbody\n')
  assert.equal(data?.description, 'one two\n')
})

void test('no frontmatter hands back the whole file', () => {
  const { data, body } = parseSkillFrontmatter('# Just Markdown\n\ntext\n')
  assert.equal(data, null)
  assert.equal(body, '# Just Markdown\n\ntext')
})

void test('malformed YAML is a body-only skill, not a parse error', () => {
  const { data, body } = parseSkillFrontmatter('---\nname: [unclosed\n---\nbody\n')
  assert.equal(data, null)
  assert.equal(body, '---\nname: [unclosed\n---\nbody')
})

void test('CRLF frontmatter parses', () => {
  const { data, body } = parseSkillFrontmatter('---\r\nname: pdf\r\ndescription: d\r\n---\r\n\r\nbody\r\n')
  assert.equal(data?.name, 'pdf')
  assert.equal(body, 'body')
})
