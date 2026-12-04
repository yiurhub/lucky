/**
 * Park relay — dsh's two interaction waterfalls (`approval/request`,
 * `user-questions/request`) reach the platform chat a gateway session talks
 * to. dsh's own terminals have no chat to ask: the approval waterfall ends at
 * `unavailable` (fail-closed) and the ask waterfall at `NO_PROVIDER`. This
 * listener carries either question to the chat the turn came from, and the
 * human's reply IN THAT CHAT is the answer — the same shape lucky's chat
 * surface uses for its window: a session's own surface answers, every other
 * session keeps dsh's native card.
 *
 * The prompt rendering, the reply grammar, the one-park-per-instance hold and
 * its deadline are the engine's (`@lucky/gateway`'s parks module); this file
 * is only the dsh waterfall wiring and the rule layer the window's own verdict
 * applies. Anything the relay cannot turn into a faithful dsh value — no
 * reachable chat, an unrecognised reply, a question the chat cannot answer —
 * is delegated or settled as unanswered.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-user-questions'
import { matchPermissionPattern, rememberApproval } from '@lucky/permissions'
import {
  approvalChoice,
  approvalPrompt,
  argsOf,
  gatewayInstanceOf,
  gatewayLogger,
  getAdapter,
  parkTargetOf,
  parkTimeoutOf,
  relay,
  relayQuestions,
} from '@lucky/gateway'

const log = gatewayLogger('gateway:parks')

/** Register the gateway's answerers on dsh's two interaction waterfalls,
 *  prepended. dsh's
 *  api-remotes forwarder ships a connected web client every scoped park it
 *  sees, and it is composed ahead of every bundle plugin — a plain answerer
 *  therefore never runs: the dsh card claims the park and a chat-only session
 *  waits on a window nobody is looking at. Ahead of it the relay still owns
 *  only the turns a gateway instance drives (`parkTargetOf`), and a relay that
 *  cannot deliver delegates, so a park the chat cannot take lands where it
 *  lands today. */
export function installParkRelay(ctx: Context): void {
  ctx.on(
    'approval/request',
    async (req, next) => {
      const target = parkTargetOf(req.agent)
      if (!target) {
        // A gateway-owned turn whose transport is down must not fall through
        // to the dsh card: nobody is looking at that window, the turn hangs,
        // and the chat's reply is later read as ordinary text. Fail closed.
        const sessionId = String(req.agent.id)
        const instance = gatewayInstanceOf(sessionId)
        if (instance && !getAdapter(instance)) {
          log.warn({ instance, session: sessionId }, 'gateway instance offline — rejecting the park')
          return 'rejected'
        }
        return next()
      }
      const args = argsOf(req.agent, req.callId)
      // The rule layer is registered behind this answerer, so its verdict is
      // taken here — the same two branches lucky's own surface applies, from
      // the same matcher the rule plugin itself is built on. A denied call is
      // never put to a human; an allowed one is not asked about again.
      const rule = matchPermissionPattern(req.toolName, args)
      if (rule?.behavior === 'deny') return 'rejected'
      if (rule?.behavior === 'allow') return 'allowed-once'
      const prompt = approvalPrompt(req.toolName, req.reason, args)
      const deadline = await parkTimeoutOf(target.instanceId)
      const result = await relay(
        target.instanceId,
        target.source.chatId,
        prompt,
        approvalChoice,
        req.signal,
        deadline,
      )
      if (!result.delivered) return next()
      // "允许始终" persists the rule the window's own verdict would —
      // the same call, so the rule it writes is the rule the rules layer reads.
      if (result.value?.remember) rememberApproval(req.toolName, args)
      // Nobody awake to decide. `decide()` races the signal, so an abandoned
      // request lands on 'cancelled' whatever this returns; the deadline is
      // the case this answerer owns, and it is a refusal — the model is told
      // no and gets on with the turn instead of holding it for the night.
      if (result.timedOut) return 'rejected'
      return result.value?.outcome ?? (req.signal?.aborted ? 'cancelled' : 'unavailable')
    },
    { prepend: true },
  )
  ctx.on(
    'user-questions/request',
    async (request, next) => {
      const target = parkTargetOf(request.agent)
      if (!target) return next()
      const deadline = await parkTimeoutOf(target.instanceId)
      const answers = await relayQuestions(
        target.instanceId,
        target.source.chatId,
        request.questions,
        request.signal,
        deadline,
      )
      if (answers) return { answers }
      // An abandoned ask is dsh's own ASK_ABORTED: ask() maps any other throw on
      // an aborted signal onto it. An ask that was merely never answered
      // delegates, so the chain's own terminal decides.
      if (request.signal?.aborted) throw new Error('ask_user_question was aborted before the user answered')
      return next()
    },
    { prepend: true },
  )
}
