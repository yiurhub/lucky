/** Optional LLM consolidation of the derived L1/L2 layers.
 *
 *  The projection is always readable without a model; this file only owns the
 *  one explicit request that turns a session's atoms into scene summaries and
 *  durable profile lines. The result is a lucky-owned JSON file beside the
 *  session's notes, never a second copy of the source entries. */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getLuckyDir } from '@lucky/home-paths'
import type { MemoryLayers } from './layers.js'

export interface DistilledScene {
  title: string
  summary: string
}

export interface DistilledMemory {
  at: number
  model: string
  scenes: DistilledScene[]
  profile: string[]
}

/** Mirror of notes.ts's segment guard — the file sits beside the session's notes. */
function isSafeSegment(sid: string): boolean {
  if (!sid || sid === '.' || sid === '..') return false
  if (/[\\/:\x00-\x1f]/.test(sid)) return false
  return sid === sid.trim() && !sid.endsWith('.')
}

export function distilledFile(sessionId: string): string {
  if (!isSafeSegment(sessionId)) throw new Error(`invalid session id "${sessionId}"`)
  return join(getLuckyDir(), 'memory', sessionId, 'distilled.json')
}

export async function readDistilled(sessionId: string): Promise<DistilledMemory | null> {
  try {
    return JSON.parse(await readFile(distilledFile(sessionId), 'utf-8')) as DistilledMemory
  } catch {
    return null
  }
}

export async function writeDistilled(sessionId: string, value: DistilledMemory): Promise<void> {
  const file = distilledFile(sessionId)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify(value, null, 2), 'utf-8')
}

/** One message for the consolidator: every atom is labelled with its source
 *  scene so the model can group rather than invent. A previous distillation's
 *  scenes are excluded — consolidating summaries again compounds drift and
 *  keeps stale lines alive; only the source notes/knowledge go in. */
export function distillPrompt(layers: MemoryLayers): string {
  const scenes = layers.scenes
    .filter(scene => scene.source !== 'distilled.json')
    .map((scene) => {
      const atoms = layers.atoms.filter(atom => atom.sceneId === scene.id).map(atom => `- ${atom.text}`)
      return `## ${scene.title} (${scene.source})\n${atoms.join('\n')}`
    })
    .join('\n\n')
  return `请把下面的记忆原子整理成可追溯的场景摘要和稳定用户画像。

只输出严格 JSON，不要 Markdown 代码块：
{"scenes":[{"title":"场景标题","summary":"2-4 句摘要，保留关键事实"}],"profile":["跨会话稳定的用户事实或偏好"]}

规则：
- scenes 只能来自给定场景，不得新增来源；
- summary 只压缩已有原子，不推测；
- profile 只保留跨会话稳定事实，最多 12 条；
- 没有内容就返回空数组。

${scenes}`
}

/** Parse the model reply without trusting its surrounding prose. */
export function parseDistilled(text: string, model: string): DistilledMemory {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('memory distill: model returned no JSON object')
  const parsed = JSON.parse(text.slice(start, end + 1)) as {
    scenes?: Array<{ title?: unknown; summary?: unknown }>
    profile?: unknown[]
  }
  const scenes = (parsed.scenes ?? [])
    .filter((scene): scene is { title: string; summary: string } =>
      typeof scene.title === 'string' && scene.title.trim() !== ''
      && typeof scene.summary === 'string' && scene.summary.trim() !== '')
    .map(scene => ({ title: scene.title.trim(), summary: scene.summary.trim() }))
  const profile = (parsed.profile ?? [])
    .filter((line): line is string => typeof line === 'string' && line.trim() !== '')
    .map(line => line.trim())
    .slice(0, 12)
  return { at: Date.now(), model, scenes, profile }
}
