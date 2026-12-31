// @vitest-environment jsdom
// Self-check for the usage display template filler: it runs on the shared
// template engine, so missing variables render empty and escapes apply.
import { test } from 'vitest'
import assert from 'node:assert/strict'
import { fillTemplate } from '@lucky/ui-settings-providers/providers/usage-query.js'

void test('fillTemplate substitutes placeholders and leaves absent variables empty', () => {
  assert.equal(fillTemplate('{{labelSp}}剩余 {{value}}%', { labelSp: '5 小时 ', value: '42' }), '5 小时 剩余 42%')
  assert.equal(fillTemplate('{{time}}后重置', {}), '后重置')
  assert.equal(fillTemplate('{{ value }}', { value: '3' }), '3')
})

void test('fillTemplate follows the shared escape and syntax rules', () => {
  assert.equal(fillTemplate('\\{{value}}={{value}}', { value: '9' }), '{{value}}=9')
  assert.throws(() => fillTemplate('{{value', {}), /Unclosed/u)
  assert.throws(() => fillTemplate('{{bad name}}', {}), /Invalid/u)
})
