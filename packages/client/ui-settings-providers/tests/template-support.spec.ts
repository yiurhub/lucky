// Self-check for the provider editors' shared template validation: preset JSON
// inspection, diagnostics with 1-based copy positions and shared-engine guards.
import { readFileSync } from 'node:fs'
import { test } from 'vitest'
import assert from 'node:assert/strict'
import type { Translate } from '@lucky/client-runtime/i18n.js'
import {
  inspectPreset,
  parsePreset,
  presetDiagnosticText,
  templateDiagnosticText,
} from '@lucky/ui-settings-providers/providers/template-support.js'

const translate: Translate = (key, params) => `${key}|${JSON.stringify(params ?? {})}`

void test('parsePreset distinguishes unset, invalid JSON and objects', () => {
  assert.equal(parsePreset('   '), undefined)
  assert.equal(parsePreset('[]'), null)
  assert.equal(parsePreset('"text"'), null)
  assert.equal(parsePreset('{bad'), null)
  assert.deepEqual(parsePreset('{"input":"{{text}}"}'), { input: '{{text}}' })
})

void test('inspectPreset counts fields and surfaces template diagnostics', () => {
  const unset = inspectPreset('')
  assert.deepEqual(unset, { value: undefined, fields: 0, diagnostic: null })
  assert.deepEqual(inspectPreset('[1]'), { value: null, fields: -1, diagnostic: null })
  assert.deepEqual(inspectPreset('{"input":"{{text}}"}'), {
    value: { input: '{{text}}' },
    fields: 1,
    diagnostic: null,
  })

  const invalid = inspectPreset('{"input":{"text":"prefix {{bad name}}"}}')
  assert.equal(invalid.fields, 1)
  assert.deepEqual(invalid.diagnostic, {
    code: 'invalid',
    position: 7,
    detail: '{{bad name}}',
    message: 'Invalid template placeholder "{{bad name}}" at position 7',
    path: 'input.text',
  })
  assert.equal(inspectPreset(JSON.stringify({ parts: ['ok', '{{text'] })).diagnostic?.code, 'unclosed')
})

void test('diagnostic copy uses 1-based positions and prefixes the preset field path', () => {
  assert.equal(
    templateDiagnosticText(
      { code: 'unclosed', position: 4, detail: '{{x', message: 'Unclosed' },
      translate,
    ),
    'template.unclosed|{"position":5}',
  )
  assert.equal(
    templateDiagnosticText(
      { code: 'invalid', position: 7, detail: '{{bad name}}', message: 'Invalid' },
      translate,
    ),
    'template.invalid|{"position":8,"detail":"{{bad name}}"}',
  )
  const preset = presetDiagnosticText(
    { code: 'unclosed', position: 0, detail: '{{x', message: 'Unclosed', path: 'input.text' },
    translate,
  )
  assert.match(preset, /^preset\.syntaxErrorAt\|/u)
  assert.match(preset, /input\.text/u)
  assert.match(preset, /template\.unclosed/u)
  assert.equal(
    presetDiagnosticText(
      { code: 'unclosed', position: 0, detail: '{{x', message: 'Unclosed', path: '' },
      translate,
    ),
    'template.unclosed|{"position":1}',
  )
})

void test('both advanced editors and the script builder use the shared engine', () => {
  const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8')
  const modal = read('../src/providers/provider-add-modal.tsx')
  const usageModal = read('../src/providers/usage-script-modal.tsx')
  const usageQuery = read('../src/providers/usage-query.ts')
  const usageScript = read('../../../providers/providers/src/usage-script.ts')
  assert.match(modal, /inspectPreset\(/u)
  assert.match(modal, /presetDiagnosticText\(/u)
  assert.match(usageModal, /validateTemplate\(/u)
  assert.match(usageQuery, /renderTemplate\(/u)
  assert.match(usageScript, /renderTemplate\(/u)
  for (const source of [usageQuery, usageScript]) {
    assert.doesNotMatch(source, /replaceAll\('\{\{/u)
    assert.doesNotMatch(source, /replace\(\/\\\{\\\{/u)
  }
})
