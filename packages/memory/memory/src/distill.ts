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
import { isSafeSegment } from './notes.js'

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

export function distilledFile(sessionId: string): string {
  if (!isSafeSegment(sessionId)) throw new Error(`invalid session id "${sessionId}"`)
  return join(getLuckyDir(), 'memory', sessionId, 'distilled.json')
}

export async function readDistilled(sessionId: string): Promise<DistilledMemory | null> {
  try {
    const raw: unknown = JSON.parse(await readFile(distilledFile(sessionId), 'utf-8'))
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
    const stored = raw as Record<string, unknown>
    const scenes = Array.isArray(stored.scenes)
      ? stored.scenes.filter((scene): scene is DistilledScene =>
        scene !== null && typeof scene === 'object'
        && typeof (scene as Record<string, unknown>).title === 'string'
        && typeof (scene as Record<string, unknown>).summary === 'string')
      : []
    const profile = Array.isArray(stored.profile)
      ? stored.profile.filter((line): line is string => typeof line === 'string')
      : []
    return {
      at: typeof stored.at === 'number' && Number.isFinite(stored.at) ? stored.at : 0,
      model: typeof stored.model === 'string' ? stored.model : '',
      scenes,
      profile,
    }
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
  let parsed: {
    scenes?: Array<{ title?: unknown; summary?: unknown }>
    profile?: unknown[]
  }
  try {
    parsed = JSON.parse(text.slice(start, end + 1)) as typeof parsed
  } catch (e) {
    throw new Error(`模型返回的整理结果不是有效 JSON${e instanceof Error ? `（${e.message}）` : ''}`)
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
