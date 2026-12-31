// Self-check for the JSON preset template engine: typed whole-value
// substitution, string interpolation, escaping, missing-variable errors and
// recursive object/array rendering.
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { substituteTemplate } from '@lucky/tts/template.js'

void test('whole-string placeholders preserve the variable JSON type', () => {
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
      },
      { text: 'hi', speed: 1.5, flag: false, object: { a: 1 }, list: [1, 'x'], nil: null },
    ),
    { text: 'hi', speed: 1.5, flag: false, object: { a: 1 }, list: [1, 'x'], nil: null, spaced: 1.5 },
  )
})

void test('embedded placeholders interpolate as strings', () => {
  assert.deepEqual(
    substituteTemplate(
      { line: 'say {{text}} to {{voice}} {{speed}} times', nested: 'obj={{object}}', bool: 'v={{flag}}' },
      { text: 'hi', voice: 'v', speed: 2, object: { a: 1 }, flag: true },
    ),
    { line: 'say hi to v 2 times', nested: 'obj={"a":1}', bool: 'v=true' },
  )
})

void test('backslash escapes literal delimiters and itself', () => {
  assert.equal(substituteTemplate('\\{{text}}', { text: 'hi' }), '{{text}}')
  assert.equal(substituteTemplate('\\\\{{text}}', { text: 'hi' }), '\\hi')
  assert.equal(substituteTemplate('a\\}}b', {}), 'a}}b')
  assert.equal(substituteTemplate('{{text}}', { text: 'hi' }), 'hi')
})

void test('missing, unknown or malformed placeholders fail loud', () => {
  assert.throws(() => substituteTemplate('{{nope}}', { text: 'hi' }), /nope/u)
  assert.throws(() => substituteTemplate({ speed: '{{speed}}' }, { text: 'hi' }), /speed/u)
  assert.throws(() => substituteTemplate('prefix {{nope}}', { text: 'hi' }), /nope/u)
  assert.throws(() => substituteTemplate('{{text', { text: 'hi' }), /Unclosed/u)
  assert.throws(() => substituteTemplate('{{bad name}}', {}), /Invalid/u)
})

void test('objects and arrays are templated recursively', () => {
  assert.deepEqual(
    substituteTemplate(
      { input: ['{{text}}', { voice: '{{voice}}', tags: ['t-{{model}}'] }], keep: 42, off: false, nil: null },
      { text: 'hello', voice: 'zh', model: 'acme-voice' },
    ),
    { input: ['hello', { voice: 'zh', tags: ['t-acme-voice'] }], keep: 42, off: false, nil: null },
  )
  assert.deepEqual(substituteTemplate(['{{text}}', '{{speed}}'], { text: 'hi', speed: 2 }), ['hi', 2])
})
