// Self-check for the shared template engine: compiled parts and cache reuse,
// string rendering with missing-variable policies, escapes, typed JSON-tree
// substitution, validation diagnostics and error positions.
import { test } from 'vitest'
import assert from 'node:assert/strict'
import {
  TemplateSyntaxError,
  compileTemplate,
  renderTemplate,
  substituteTemplate,
  validateTemplate,
  validateTemplateTree,
} from '@lucky/util-core/template.js'

void test('compileTemplate parses literal and placeholder parts with offsets', () => {
  const compiled = compileTemplate('hi {{ name }}!')
  assert.deepEqual(compiled.parts, [
    { kind: 'literal', value: 'hi ' },
    { kind: 'placeholder', name: 'name', start: 3, end: 13 },
    { kind: 'literal', value: '!' },
  ])
  assert.equal(compiled.parts[1]?.kind === 'placeholder' && compiled.source.slice(3, 13), '{{ name }}')
})

void test('compiled templates are cached by source and reused', () => {
  const first = compileTemplate('cached {{text}} {{text}}')
  const second = compileTemplate('cached {{text}} {{text}}')
  assert.equal(first, second)
  assert.notEqual(first, compileTemplate('different {{text}}'))
  assert.deepEqual(renderTemplate(first, { text: 'x' }), 'cached x x')
})

void test('renderTemplate interpolates strings and stringifies embedded values', () => {
  const vars = { text: 'hi', n: 2, flag: true, nil: null, obj: { a: 1 }, list: [1, 'x'] }
  assert.equal(renderTemplate('{{text}} {{n}} {{flag}} {{nil}}', vars), 'hi 2 true null')
  assert.equal(renderTemplate('obj={{obj}} list={{list}}', vars), 'obj={"a":1} list=[1,"x"]')
  assert.equal(renderTemplate('empty', vars), 'empty')
  assert.equal(renderTemplate('', vars), '')
})

void test('escapes render literal braces and backslashes', () => {
  assert.equal(renderTemplate('\\{{text}}', { text: 'hi' }), '{{text}}')
  assert.equal(renderTemplate('\\\\{{text}}', { text: 'hi' }), '\\hi')
  assert.equal(renderTemplate('a\\}}b', {}), 'a}}b')
  assert.equal(renderTemplate('a\\nb \\q', {}), 'a\\nb \\q')
  assert.equal(renderTemplate('trailing\\', {}), 'trailing\\')
})

void test('missing variable policy is configurable', () => {
  assert.throws(() => renderTemplate('{{nope}}', {}), /Template variable "nope" is missing/u)
  assert.equal(renderTemplate('a{{nope}}b', {}, { missing: 'empty' }), 'ab')
  assert.equal(renderTemplate('a{{ nope }}b', {}, { missing: 'leave' }), 'a{{ nope }}b')
  assert.equal(renderTemplate('{{present}}', { present: '' }, { missing: 'error' }), '')
})

void test('typed JSON substitution keeps whole-string types and recurses', () => {
  assert.deepEqual(
    substituteTemplate(
      {
        text: '{{text}}',
        speed: '{{speed}}',
        flag: '{{flag}}',
        object: '{{object}}',
        list: '{{list}}',
        nil: '{{nil}}',
        spaced: '{{ speed }}',
        embedded: 'say {{text}} to {{object}}',
        nested: ['{{text}}', { voice: '{{voice}}', tags: ['t-{{model}}'] }],
        keep: 42,
        off: false,
      },
      {
        text: 'hi',
        voice: 'v',
        speed: 1.5,
        flag: false,
        object: { a: 1 },
        list: [1, 'x'],
        nil: null,
        model: 'acme',
      },
    ),
    {
      text: 'hi',
      speed: 1.5,
      flag: false,
      object: { a: 1 },
      list: [1, 'x'],
      nil: null,
      spaced: 1.5,
      embedded: 'say hi to {"a":1}',
      nested: ['hi', { voice: 'v', tags: ['t-acme'] }],
      keep: 42,
      off: false,
    },
  )
  assert.equal(substituteTemplate('{{speed}}', { speed: 2 }), 2)
  assert.deepEqual(substituteTemplate(['{{text}}', '{{speed}}'], { text: 'hi', speed: 2 }), ['hi', 2])
})

void test('typed substitution fails loud on missing variables and malformed syntax', () => {
  assert.throws(() => substituteTemplate('{{nope}}', { text: 'hi' }), /nope/u)
  assert.throws(() => substituteTemplate({ speed: '{{speed}}' }, { text: 'hi' }), /speed/u)
  assert.throws(() => substituteTemplate('prefix {{nope}}', { text: 'hi' }), /nope/u)
  assert.throws(() => substituteTemplate('{{text', { text: 'hi' }), /Unclosed/u)
  assert.throws(() => substituteTemplate('{{bad name}}', {}), /Invalid/u)
  assert.throws(() => substituteTemplate('{{text}}', { text: undefined }), /missing/u)
})

void test('validateTemplate reports code, position and detail', () => {
  assert.equal(validateTemplate('ok {{text}} \\{{escaped}}'), null)
  assert.deepEqual(validateTemplate('ab{{text'), {
    code: 'unclosed',
    position: 2,
    detail: '{{text',
    message: 'Unclosed template placeholder at position 2',
  })
  assert.deepEqual(validateTemplate('x {{bad name}} y'), {
    code: 'invalid',
    position: 2,
    detail: '{{bad name}}',
    message: 'Invalid template placeholder "{{bad name}}" at position 2',
  })
  assert.equal(validateTemplate('{{}}')?.code, 'invalid')
  assert.equal(validateTemplate('{{ 9bad }}')?.code, 'invalid')
})

void test('compileTemplate throws TemplateSyntaxError carrying the diagnostic', () => {
  assert.throws(
    () => compileTemplate('{{text'),
    (error: unknown) => {
      assert.ok(error instanceof TemplateSyntaxError)
      assert.equal(error.position, 0)
      assert.equal(error.diagnostic.code, 'unclosed')
      assert.match(error.message, /Unclosed/u)
      return true
    },
  )
})

void test('validateTemplateTree walks objects and arrays and reports the leaf path', () => {
  assert.equal(validateTemplateTree({ input: '{{text}}', nested: { list: ['t-{{model}}'] } }), null)
  assert.deepEqual(
    validateTemplateTree({ input: { text: 'prefix {{bad name}}' } }),
    {
      code: 'invalid',
      position: 7,
      detail: '{{bad name}}',
      message: 'Invalid template placeholder "{{bad name}}" at position 7',
      path: 'input.text',
    },
  )
  const unclosed = validateTemplateTree({ parts: ['ok', '{{text'] })
  assert.equal(unclosed?.code, 'unclosed')
  assert.equal(unclosed?.path, 'parts.1')
  assert.equal(validateTemplateTree('{{oops')?.path, '')
  assert.equal(validateTemplateTree(42), null)
  assert.equal(validateTemplateTree(null), null)
})
