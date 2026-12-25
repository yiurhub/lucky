// Self-check for the memory consolidator's input.
//
// A previous distillation is already a summary of the source atoms. Feeding it
// back into the next consolidation lets the model summarize its own output:
// stale lines survive forever and each pass drifts further from the notes. The
// prompt may only carry source scenes.
import { test } from 'vitest'
import assert from 'node:assert/strict'
import type { MemoryLayers } from '@lucky/memory/layers.js'

const { distillPrompt } = await import('@lucky/memory/distill.js')

const layers: MemoryLayers = {
  sessionId: 's1',
  atoms: [
    { id: 'a1', layer: 'L1', source: 'memory', sceneId: 'scene:notes', sceneTitle: 'Notes', text: '用户偏好深色主题' },
    { id: 'a2', layer: 'L1', source: 'doc', sceneId: 'scene:distilled:0', sceneTitle: '旧摘要', text: '旧的蒸馏摘要正文' },
  ],
  scenes: [
    { id: 'scene:notes', layer: 'L2', title: 'Notes', source: 'MEMORY.md', atomCount: 1 },
    { id: 'scene:distilled:0', layer: 'L2', title: '旧摘要', source: 'distilled.json', atomCount: 1 },
  ],
  persona: ['用户使用 Windows'],
}

void test('the prompt carries source scenes but not a previous distillation', () => {
  const prompt = distillPrompt(layers)
  assert.match(prompt, /用户偏好深色主题/u)
  assert.doesNotMatch(prompt, /旧的蒸馏摘要正文/u)
  assert.doesNotMatch(prompt, /## 旧摘要/u)
})
