/**
 * `/voice` — hermes' gateway voice-mode switch (gateway/slash_commands.py:57,656)
 * as one command on dsh's registry, so the line works typed in a chat and in
 * the console with no gateway-side parsing.
 *
 * Hermes keys the mode by chat, and so does this: the handler asks the gateway
 * which chat the session's in-flight turn belongs to (`voiceTargetOf`) and
 * stores the mode under that instance's `voice_modes` in
 * ~/.lucky/gateway.json. A surface with no chat — the console — has none.
 */

import type { Context } from '@deepseek-ai/cordis'
import { CommandDefinitionId } from '@deepseek-ai/dsh-commands'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'

/** The three voice modes (hermes `_VOICE_MODES`, run_voice.py:30). */
type VoiceMode = 'off' | 'voice_only' | 'all'

/** Structural face of the @lucky/dsh-gateway ctx service (kept local so this
 *  plugin has no package edge into the gateway). */
interface GatewayFace {
  voiceTargetOf(sessionId: string): VoiceTarget | undefined
  voiceModeOf(instanceId: string, chatId: string): Promise<VoiceMode | undefined>
  setVoiceMode(instanceId: string, chatId: string, mode: VoiceMode): Promise<{ ok: boolean; error?: string }>
  voiceChannelJoin(
    instanceId: string,
    chatId: string,
    userId?: string,
    guildId?: string,
  ): Promise<{ ok: boolean; text: string }>
  voiceChannelLeave(instanceId: string, chatId: string, guildId?: string): Promise<{ ok: boolean; text: string }>
  voiceChannelInfo(instanceId: string, guildId?: string): Promise<VoiceChannelInfo | undefined>
}

/** Who is in the bot's voice channel (the gateway's own `VoiceChannelInfo`). */
interface VoiceChannelInfo {
  channelName: string
  memberCount: number
  members: Array<{ userId: string; displayName: string }>
}

/** The instance and chat a command line came from — the pair a mode is stored
 *  under, matching hermes' `<platform>:<chat_id>` key — plus the sender whose
 *  voice channel `/voice channel` joins and the server they are in. */
interface VoiceTarget {
  instanceId: string
  chatId: string
  userId?: string
  guildId?: string
  supportsVoiceChannel: boolean
}

/** Argument → stored mode (hermes `_VOICE_MODE_BY_ARG`, slash_commands.py:57);
 *  an argument outside this table falls through to the toggle. */
const MODE_BY_ARG: Record<string, VoiceMode | undefined> = {
  on: 'voice_only',
  enable: 'voice_only',
  off: 'off',
  disable: 'off',
  tts: 'all',
}

/** Set-confirmations, verbatim from locales/en.yaml:454-456. */
const CONFIRM: Record<VoiceMode, string> = {
  voice_only: "Voice mode enabled.\nI'll reply with voice when you send voice messages.\nUse /voice tts to get voice replies for all messages.",
  off: 'Voice mode disabled. Text-only replies.',
  all: 'Auto-TTS enabled.\nAll replies will include a voice message.',
}

/** Mode labels `/voice status` renders (hermes `label_*`, en.yaml:464-466). */
const STATUS_LABEL: Record<VoiceMode, string> = {
  off: 'Off (text only)',
  voice_only: 'On (voice reply to voice messages)',
  all: 'TTS (voice reply to all messages)',
}

/** Toggle confirmations (hermes `enabled_short` / `disabled_short`). */
const ENABLED_SHORT = 'Voice mode enabled.'
const DISABLED_SHORT = 'Voice mode disabled.'

/** The discoverability block a bare invocation answers with (hermes `help`,
 *  en.yaml:467). The voice-channel segment (en.yaml:468) is appended only
 *  where the adapter has voice channels to join — and it promises less than
 *  hermes' does: lucky synthesizes and speaks, it does not listen. */
function helpText(toggle: string, voiceChannels: boolean): string {
  const lines = [
    toggle,
    '',
    '**How /voice works**',
    '• `/voice on` — voice reply when you send a voice message',
    '• `/voice tts` — voice reply to *every* message',
    '• `/voice off` — back to text-only replies',
    '• `/voice status` — show the current mode',
    '• `/voice` (no argument) — quick toggle between on and off',
  ]
  if (voiceChannels) {
    lines.push(
      '',
      '**Live voice channels (Discord)**',
      "• Join a voice channel first, then `/voice channel` — I'll join and speak my replies",
      '• `/voice leave` — disconnect from the voice channel',
    )
  }
  return lines.join('\n')
}

/** Parsed `/voice` grammar (hermes' branch order, slash_commands.py:666). */
type VoiceCommand =
  | { readonly kind: 'set'; readonly mode: VoiceMode }
  | { readonly kind: 'status' }
  | { readonly kind: 'toggle' }
  | { readonly kind: 'join' }
  | { readonly kind: 'leave' }

/** Parse only the grammar owned by `/voice`. Anything else — an unknown
 *  argument and an empty one alike — toggles, which is hermes' last branch
 *  (slash_commands.py:699). */
function parseVoiceCommand(rawInput: string): VoiceCommand {
  const arg = rawInput.trim().toLowerCase()
  if (arg === 'status') return { kind: 'status' }
  if (arg === 'channel' || arg === 'join') return { kind: 'join' }
  if (arg === 'leave') return { kind: 'leave' }
  const mode = MODE_BY_ARG[arg]
  return mode === undefined ? { kind: 'toggle' } : { kind: 'set', mode }
}

/** Persist one mode and answer with the reply the branch that asked for it
 *  pairs with — hermes' `_set_mode` plus its confirmation key (line 667). */
async function applyVoiceMode(
  gateway: GatewayFace,
  target: VoiceTarget,
  mode: VoiceMode,
  reply: string,
): Promise<CommandResult> {
  const saved = await gateway.setVoiceMode(target.instanceId, target.chatId, mode)
  if (!saved.ok) return { kind: 'error', text: saved.error ?? 'voice mode not saved' }
  return { kind: 'success', text: reply }
}

/** Execute one parsed command against the chat the line arrived from. */
async function executeVoiceCommand(
  gateway: GatewayFace,
  target: VoiceTarget,
  command: VoiceCommand,
): Promise<CommandResult> {
  if (command.kind === 'join' || command.kind === 'leave') {
    const result =
      command.kind === 'join'
        ? await gateway.voiceChannelJoin(target.instanceId, target.chatId, target.userId, target.guildId)
        : await gateway.voiceChannelLeave(target.instanceId, target.chatId, target.guildId)
    // Every answer a join or a leave produces is meant for the user to read;
    // only a handshake that failed is an error.
    return { kind: result.ok ? 'success' : 'error', text: result.text }
  }
  const current = await gateway.voiceModeOf(target.instanceId, target.chatId)
  if (command.kind === 'status') {
    const mode = current ?? 'off'
    const lines = [`Voice mode: ${STATUS_LABEL[mode]}`]
    // Connected to a voice channel, the status carries who is in it too
    // (slash_commands.py:683).
    const info = await gateway.voiceChannelInfo(target.instanceId, target.guildId)
    if (info) {
      lines.push(`Voice channel: #${info.channelName}`, `Participants: ${info.memberCount}`)
      for (const member of info.members) lines.push(`  - ${member.displayName}`)
    }
    return { kind: 'success', text: lines.join('\n') }
  }
  if (command.kind === 'toggle') {
    // Off — or unset, which reads as off — turns the voice on; on/all turns it
    // off (slash_commands.py:700).
    const mode: VoiceMode = (current ?? 'off') === 'off' ? 'voice_only' : 'off'
    return applyVoiceMode(
      gateway,
      target,
      mode,
      helpText(mode === 'off' ? DISABLED_SHORT : ENABLED_SHORT, target.supportsVoiceChannel),
    )
  }
  return applyVoiceMode(gateway, target, command.mode, CONFIRM[command.mode])
}

/** Resolve the chat this line arrived from — the mode belongs to that chat, as
 *  it does in hermes — then run the parsed grammar against it. A line from a
 *  surface with no chat (the console) has nowhere to store one. */
async function runVoiceCommand(ctx: Context, invocation: CommandInvocation): Promise<CommandResult> {
  const gateway = ctx.get('luckyGateway') as GatewayFace | undefined
  if (!gateway) return { kind: 'error', text: 'The gateway is not composed, so /voice has no mode to switch.' }
  const target = gateway.voiceTargetOf(String(invocation.agent.session.header.id))
  if (!target) {
    return {
      kind: 'error',
      text: 'This session is not driven by a chat right now, so /voice has no chat to switch. Type it in the chat the bot is in.',
    }
  }
  return executeVoiceCommand(gateway, target, parseVoiceCommand(invocation.rawInput))
}

/** Register the `/voice` command for every composed command adapter. */
export function register(ctx: Context): void {
  ctx.commands.register({
    // The identity the client's face table keys on (patched into
    // @deepseek-ai/dsh-client-ui-commands): without it the row renders bare.
    definitionId: CommandDefinitionId('@lucky/dsh-commands'),
    name: 'voice',
    description: '切换语音回复模式',
    input: { hint: '[on|off|tts|channel|leave|status]' },
    handler: invocation => runVoiceCommand(ctx, invocation),
  })
}
