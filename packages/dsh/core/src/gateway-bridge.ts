/** The dsh side of the gateway bridge: the backend provides platform turns
 *  through this host service, so the turn seam, the settled-reply read and the
 *  session-reference grammar all stay in the engine adapter instead of the
 *  engine-neutral boot hook. `@lucky/dsh-gateway` publishes it as
 *  `agentBridge`. */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { formatSessionReferenceMention } from '@deepseek-ai/dsh-session-reference'
import type { AgentContext } from '@lucky/agent-contract'
import { frameText } from '@lucky/agent/wire.js'
import { isDeleted } from './session-config.js'
import { getDefaultCwd } from '@lucky/settings/store.js'
import { errorMessage } from '@lucky/util-core/errors.js'
import logger from '@lucky/util-core/logger.js'
import { invoke } from './loop.js'
import { dshSurfaceMessages, dshTranscriptMessages } from './read.js'

const log = logger('gateway-bridge')

/** Per-turn extras the gateway bridge carries. `onDelta` receives the turn's
 *  streaming content deltas (platform progressive edit), an empty one marking
 *  the break between two assistant segments; `images` rides the dsh attachment
 *  admission as native image blocks. */
export interface BridgeTurnOptions {
  onDelta?: (delta: string) => void
  images?: Array<{ data: Uint8Array; mediaType: string; name?: string }>
  /** Every other attachment the platform sent, committed verbatim to the dsh
   *  attachment store so the turn reads them as file blocks. */
  files?: Array<{ data: Uint8Array; name?: string }>
}

const BARE_MENTION = /(^|\s)@([^\s@[]+)/g

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Deterministic bare-`@label` rewrite for gateway prompts: only a resolver
 *  discovery returning exactly one candidate matching the label (title or
 *  session id) becomes the canonical `@[label](dsh-session:…)` mention the
 *  pre-step consumes; ambiguous, unmatched, or unavailable cases leave the
 *  text untouched. */
async function rewriteSessionMentions(ctx: AgentContext, sid: string, text: string): Promise<string> {
  if (!text.includes('@')) return text
  try {
    // Optional engine service: read through `ctx.get` so a tree without the
    // reference plugin answers undefined instead of an inject violation.
    const resolver = ctx.get('sessionReferenceResolver') as AgentContext['sessionReferenceResolver']
    const agent = ctx.agents.get(sid)
    if (!resolver || !agent) return text
    const labels = new Set([...text.matchAll(BARE_MENTION)].map(m => m[2]))
    let out = text
    for (const label of labels) {
      const candidates = await resolver.listCandidates(agent, label).catch(() => [])
      const exact = candidates.filter(c => c.label === label || c.sessionId === label)
      if (exact.length !== 1) continue
      const mention = formatSessionReferenceMention({
        sessionId: exact[0].sessionId as SessionId,
        label: exact[0].label,
      })
      out = out.replace(new RegExp(`(^|\\s)@${escapeRegExp(label)}(?=$|\\s)`, 'g'), `$1${mention}`)
    }
    return out
  } catch {
    return text
  }
}

/** The last settled assistant prose of a session — the fallback a chat gets
 *  when the live stream produced no content frame. Surface events first (the
 *  post-replacement view), append-origin transcript second. */
async function settledReply(sessionId: string): Promise<string> {
  for (const read of [dshSurfaceMessages, dshTranscriptMessages]) {
    try {
      const rows = await read(sessionId)
      if (rows === null) continue
      for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i]
        if (row.role === 'assistant' && row.content.trim()) return row.content
      }
    } catch {
      /* host down — the other reader still decides */
    }
  }
  return ''
}

/** Create the session a gateway conversation runs in — the dsh-native way.
 *  dsh's session controller is the seam its own client calls for a new
 *  conversation: it mints the id and establishes the session, and the id it
 *  returns is what the instance binds. Nothing lucky-side derives or reuses an
 *  id, so a deleted conversation can never come back as a suffixed successor. */
async function createGwSession(ctx: AgentContext): Promise<string> {
  const controller = ctx.sessionController
  const cwd = getDefaultCwd()
  const { sessionId } = await controller.create({ cwd: cwd ?? process.cwd() })
  // The controller's cwd route records the header only; workspace membership
  // is the registry's own call (the contract face, no engine helper).
  if (cwd !== undefined) {
    try {
      const workspace = await ctx.workspaceRegistry.create(cwd)
      await workspace.attachSession(sessionId)
    } catch (e) {
      log.warn({ err: errorMessage(e), sid: sessionId }, 'workspace membership not registered')
    }
  }
  return sessionId
}

/** Drive one gateway turn (streaming consumption, same seam as the
 *  non-streaming chat branch) so a failed turn's error tips-frame surfaces as
 *  the reply instead of collapsing to an empty string. Permissions are dsh's
 *  own: the session runs under whatever preset dsh pinned at creation, and an
 *  approval that comes up is relayed to the chat the turn came from.
 *  `chat: false` keeps the session off lucky's window surface. */
async function gatewayTurn(
  ctx: AgentContext,
  sessionId: string,
  text: string,
  opts: BridgeTurnOptions,
): Promise<string> {
  const startedAt = Date.now()
  try {
    const prompt = await rewriteSessionMentions(ctx, sessionId, text)
    // The settled assistant row BEFORE this turn. A command executes off-model
    // and appends no assistant message, so without this snapshot the settled
    // read below would push the PREVIOUS turn's answer as the command's reply.
    const priorSettled = await settledReply(sessionId)
    const gen = (await invoke(prompt, {
      sessionId,
      streaming: true,
      chat: false,
      // The gateway chat is the answerer for this turn's parks; the pump must
      // keep reading until the post-approval reply and the finish frame.
      awaitParks: true,
      images: opts.images,
      files: opts.files,
    })) as AsyncGenerator<{ type: string; data: unknown }>
    let out = ''
    let error = ''
    let needsBreak = false
    // A command stream has content + finish and no start frame; a model turn
    // opens with start. Only a model turn may take the settled assistant row.
    let openedTurn = false
    for await (const f of gen) {
      if (f.type === 'start') openedTurn = true
      if (f.type === 'content') {
        const delta = frameText(f.data)
        if (delta) {
          // Hermes `_stream_needs_break`: the separator is charged to the next
          // real text only, so back-to-back tool steps never stack blank lines.
          if (needsBreak && delta.trim()) {
            out += '\n\n'
            needsBreak = false
          }
          out += delta
          opts.onDelta?.(delta)
        }
      } else if (f.type === 'tool_call') {
        // Hermes turn_tool_round fires the delta callback with None before tool
        // execution: text before the tool is one segment, text after it the next.
        needsBreak = true
        opts.onDelta?.('')
      } else if (f.type === 'tips') {
        const d = f.data as { content?: string; type?: string }
        if (d.type === 'error' && !error) error = d.content ?? 'turn failed'
      }
    }
    if (!out && error) {
      log.warn({ err: error, sessionId }, 'gateway agent turn failed')
      return error
    }
    // Hermes delivers the agent's settled final_response, not the stream it
    // previewed. The durable assistant message is that answer; the frames are
    // only the live preview (and can be partial when a turn parks or the delta
    // tap misses a step). Only a model turn may use it: a command turn's reply
    // is the command's own text and its log still ends with the PREVIOUS
    // assistant row.
    let settled = ''
    if (openedTurn) {
      settled = await settledReply(sessionId)
      if (settled.trim() && settled !== priorSettled) out = settled
    }
    if (!out) {
      log.warn({ sessionId }, 'gateway agent turn produced no visible reply')
      return '⚠️ 本轮没有生成可推送的回复，请重试或换个说法。'
    }
    // Hermes' "response ready" line: the reply exists before delivery, so a
    // silent chat can be traced to send vs. generation.
    log.info({ sessionId, chars: out.length, settled: settled.length, ms: Date.now() - startedAt }, 'gateway turn reply ready')
    return out
  } catch (e: unknown) {
    log.warn({ err: errorMessage(e), sessionId }, 'gateway agent turn failed')
    throw e
  }
}

/** Publish the bridge the gateway plugin resolves per platform message. The
 *  service is dsh-side only; the engine-neutral boot hook does not carry it. */
export function provideGatewayBridge(ctx: Context): void {
  const agentCtx = ctx as unknown as AgentContext
  ctx.provide('agentBridge', {
    createSession: (): Promise<string> => createGwSession(agentCtx),
    turn: async (
      sessionId: string,
      text: string,
      opts: BridgeTurnOptions = {},
    ): Promise<{ sessionId: string; reply: string }> => {
      // The instance's session while it still exists — a bound conversation
      // deleted mid-flight gets a fresh one instead of answering from a session
      // no surface lists.
      const sid = (await isDeleted(sessionId)) ? await createGwSession(agentCtx) : sessionId
      return { sessionId: sid, reply: await gatewayTurn(agentCtx, sid, text, opts) }
    },
  })
}
