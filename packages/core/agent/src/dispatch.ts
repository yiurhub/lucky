import { errorMessage } from '@lucky/util-core/errors.js'
/** Native subagent dispatch — the coordinator's dispatcher, rebuilt on the
 *  dsh agent driver. Every dispatch (peer / nested / background) is the same
 *  primitive: a child session's native agent takes the prompt as a followup
 *  turn and the drained assistant text comes back. Runs are unattended —
 *  the child session's approval policy is `never`, so a dispatch never
 *  parks on an approval no one can answer.
 *  Degradations vs the removed coordinator: nested tasks run in a fresh
 *  child session (no shared parent history), and fork seeding copies no
 *  transcript — the child starts empty with the parent's cwd. */
import { spawn } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'
import { createMessage } from '@deepseek-ai/dsh-llm'
import { getAgent } from './registry.js'
import { DEFAULT_SESSION } from './state.js'
import { invoke } from '@lucky/dsh-core/loop.js'
import type { IResponseMessage } from './wire.js'
import logger from '@lucky/util-core/logger.js'

const log = logger('dispatch')

interface BackgroundTask {
  id: string
  agentName: string
}
/** Live background runs by task id. */
/** One streamed frame the caller's sink receives — a wire frame tagged with
 *  the agent that produced it. */
type OutChunk = IResponseMessage & { agent?: string }

const backgroundTasks = new Map<string, BackgroundTask>()

/** Run one turn on `sessionId` natively and resolve to the assistant text. */
async function runTurn(
  sid: string,
  prompt: string,
  opts: {
    signal?: AbortSignal
    cwd?: string
    onChunk?: (c: OutChunk) => void
    agentName?: string
    /** Mark THIS session unattended. Defaults to true, which only fits a
     *  session the dispatch owns: dsh's own delegation pins the policy of the
     *  child it creates, never of a session that already exists (a peer's own
     *  session keeps whatever its user chose). */
    unattended?: boolean
  } = {},
): Promise<string> {
  const unattended = opts.unattended ?? true
  const result = await invoke(prompt, {
    sessionId: sid,
    streaming: true,
    ...(unattended ? { unattended: true } : {}),
    signal: opts.signal,
    cwd: opts.cwd,
  })
  if (typeof result === 'string') throw new Error('invoke returned a string for a streaming request')
  const stream = result
  let text = ''
  for await (const frame of stream) {
    if (frame.type === 'content') {
      const d = frame.data as string | { content?: string }
      const delta = typeof d === 'string' ? d : (d.content ?? '')
      text += delta
      if (opts.onChunk) opts.onChunk({ ...frame, agent: opts.agentName })
    }
  }
  return text
}

/** Peer dispatch: every target answers in its own session; results come
 *  back as `[@name …]` blocks in registration order. */
export async function runPeerDispatch(opts: {
  names: string[]
  prompts: string[]
  parentSessionId: string
  signal?: AbortSignal
  mode?: string
  onChunk?: (c: OutChunk) => void
}): Promise<string> {
  const runs = opts.names.map(async (n, i) => {
    const target = getAgent(n)
    if (!target) return `[@${n} error] no agent registered under "@${n}".`
    try {
      const text = await runTurn(target.sessionId, opts.prompts[i], {
        signal: opts.signal,
        onChunk: opts.onChunk,
        agentName: n,
        unattended: false,
      })
      return `[@${n} replied]\n${text || '(no response)'}`
    } catch (e) {
      return `[@${n} error] ${errorMessage(e)}`
    }
  })
  return (await Promise.all(runs)).join('\n\n---\n\n')
}

/** Nested task: a fresh child session takes the task and blocks for its
 *  single-turn-run answer. `[needs input: …]` in the answer surfaces to the
 *  caller the same way the coordinator's scan did. */
export async function runNestedTask(opts: {
  agentName: string
  sessionId: string
  prompt: string
  signal?: AbortSignal
  mode?: string
  cwd?: string
  onChunk?: (c: OutChunk) => void
}): Promise<{
  kind: 'done' | 'needsInput' | 'stopped' | 'error'
  text?: string
  prompt?: string
  message?: string
  turns: number
}> {
  try {
    const text = await runTurn(opts.sessionId, opts.prompt, {
      signal: opts.signal,
      cwd: opts.cwd,
      onChunk: opts.onChunk,
      agentName: opts.agentName,
    })
    const needs = /\[needs input: ([\s\S]*)\]/.exec(text)
    if (needs) return { kind: 'needsInput', prompt: needs[1], turns: 1 }
    return { kind: 'done', text, turns: 1 }
  } catch (e) {
    if (opts.signal?.aborted) return { kind: 'stopped', turns: 0 }
    return { kind: 'error', message: errorMessage(e), turns: 0 }
  }
}

/** Background run: fire-and-forget; the child's answer is injected into the
 *  parent session as model-facing context for its next step. */
export function runAgentBackground(opts: {
  agentName: string
  prompt: string
  sessionId: string
  parentSessionId: string
  mode?: string
  cwd?: string
  cleanup?: () => Promise<void>
}): string {
  const id = `bg-${Math.random().toString(36).slice(2, 10)}`
  const task: BackgroundTask = { id, agentName: opts.agentName }
  backgroundTasks.set(id, task)
  void (async () => {
    let outcome = ''
    try {
      const text = await runTurn(opts.sessionId, opts.prompt, { cwd: opts.cwd, agentName: opts.agentName })
      outcome = text || '(no response)'
    } catch (e) {
      outcome = `(background run failed: ${errorMessage(e)})`
    } finally {
      try {
        await opts.cleanup?.()
      } catch {
        /* isolation teardown is best-effort */
      }
      const { ensureDshAgent } = await import('@lucky/dsh-core/loop.js')
      const parent = await ensureDshAgent(opts.parentSessionId || DEFAULT_SESSION, {})
      parent?.inject(
        createMessage({
          role: 'user',
          content: [{ type: 'text', text: `[${opts.agentName} finished task ${id}]\n${outcome}` }],
          source: { kind: 'user' },
        }) as never,
      )
      backgroundTasks.delete(id)
    }
  })().catch((e: unknown) => { log.warn({ err: errorMessage(e) }, 'background dispatch failed') })
  return id
}

/** Child session for fork/nested runs: fresh log, parent's cwd. No
 *  transcript copy — the fork inherits the workspace, not the history. */
export async function seedForkSession(newSessionId: string, _fromSessionId: string, cwd?: string): Promise<void> {
  void _fromSessionId
  const { createSession } = await import('@lucky/session/sessions.js')
  await createSession(newSessionId, undefined, undefined, cwd)
}

// ── worktree isolation (plain git, no coordinator) ──

function git(args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    spawn('git', args, { cwd, windowsHide: true })
      .on('close', (code, signal) => {
        if (code === 0) resolve('')
        else reject(new Error(`git ${args[0]} failed (${code ?? signal})`))
      })
      .on('error', reject)
  })
}

export async function resolveGitRoot(cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    const p = spawn('git', ['rev-parse', '--show-toplevel'], { cwd, windowsHide: true })
    let out = ''
    p.stdout.on('data', d => (out += String(d)))
    p.on('close', (code) => { resolve(code === 0 ? out.trim() : null) })
    p.on('error', () => { resolve(null) })
  })
}

export async function createAgentWorktree(slug: string, repoRoot: string): Promise<string> {
  const dir = join(tmpdir(), `lucky-wt-${slug}`)
  await git(['worktree', 'add', '--detach', dir], repoRoot)
  return dir
}

export async function removeAgentWorktree(repoRoot: string, slug: string): Promise<void> {
  const dir = join(tmpdir(), `lucky-wt-${slug}`)
  await git(['worktree', 'remove', '--force', dir], repoRoot)
}

/** Dispatch surface the tools import — the coordinator module's successor. */
export const dispatch = {
  runPeerDispatch,
  runNestedTask,
  runAgentBackground,
  seedForkSession,
  resolveGitRoot,
  createAgentWorktree,
  removeAgentWorktree,
}
export default dispatch
