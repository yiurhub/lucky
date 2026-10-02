/**
 * `/voice` — hermes' gateway voice-mode switch (gateway/slash_commands.py:57,656).
 * One executor, two doors: the platform adapters run it on inbound text (the
 * chat a `/voice …` message targets is the chat it arrived in — the same way
 * hermes' gateway owned its slash commands), and the browser surfaces apply it
 * over the gateway HTTP. The command registers natively on dsh's own command
 * UI from the browser half of @lucky/dsh-commands — lucky's one
 * command-registration entry. Grammar, mode table and reply copy are hermes'
 * verbatim.
 */

/** The three voice modes (hermes `_VOICE_MODES`, run_voice.py:30). */
export type VoiceMode = 'off' | 'voice_only' | 'all'

/** The service surface the executor drives — the gateway instance itself. */
export interface VoiceFace {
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
export interface VoiceChannelInfo {
  channelName: string
  memberCount: number
  members: Array<{ userId: string; displayName: string }>
}

/** The instance, chat and sender one `/voice` line acts on — the pair a mode
 *  is stored under, matching hermes' `<platform>:<chat_id>` key — plus the
 *  sender whose voice channel `/voice channel` joins and the server they are
 *  in. */
export interface VoiceTarget {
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
  face: VoiceFace,
  target: VoiceTarget,
  mode: VoiceMode,
  reply: string,
): Promise<{ ok: boolean; text: string }> {
  const saved = await face.setVoiceMode(target.instanceId, target.chatId, mode)
  if (!saved.ok) return { ok: false, text: saved.error ?? 'voice mode not saved' }
  return { ok: true, text: reply }
}

/** Execute one parsed command against the chat the line came from. */
async function executeVoiceCommand(
  face: VoiceFace,
  target: VoiceTarget,
  command: VoiceCommand,
): Promise<{ ok: boolean; text: string }> {
  if (command.kind === 'join' || command.kind === 'leave') {
    const result =
      command.kind === 'join'
        ? await face.voiceChannelJoin(target.instanceId, target.chatId, target.userId, target.guildId)
        : await face.voiceChannelLeave(target.instanceId, target.chatId, target.guildId)
    // Every answer a join or a leave produces is meant for the user to read;
    // only a handshake that failed is an error.
    return { ok: result.ok, text: result.text }
  }
  const current = await face.voiceModeOf(target.instanceId, target.chatId)
  if (command.kind === 'status') {
    const mode = current ?? 'off'
    const lines = [`Voice mode: ${STATUS_LABEL[mode]}`]
    // Connected to a voice channel, the status carries who is in it too
    // (slash_commands.py:683).
    const info = await face.voiceChannelInfo(target.instanceId, target.guildId)
    if (info) {
      lines.push(`Voice channel: #${info.channelName}`, `Participants: ${info.memberCount}`)
      for (const member of info.members) lines.push(`  - ${member.displayName}`)
    }
    return { ok: true, text: lines.join('\n') }
  }
  if (command.kind === 'toggle') {
    // Off — or unset, which reads as off — turns the voice on; on/all turns it
    // off (slash_commands.py:700).
    const mode: VoiceMode = (current ?? 'off') === 'off' ? 'voice_only' : 'off'
    return applyVoiceMode(
      face,
      target,
      mode,
      helpText(mode === 'off' ? DISABLED_SHORT : ENABLED_SHORT, target.supportsVoiceChannel),
    )
  }
  return applyVoiceMode(face, target, command.mode, CONFIRM[command.mode])
}

/** The one-line door: a `/voice …` line against one chat.
 *  @returns the reply the chat gets, or undefined when the line is not
 *   `/voice` and belongs to the ordinary turn path. */
export async function runVoiceLine(
  face: VoiceFace,
  target: VoiceTarget,
  line: string,
): Promise<{ ok: boolean; text: string } | undefined> {
  // dsh's own split (name and verbatim rawInput) applied to the one command
  // this module owns.
  const match = /^\s*\/voice(?:\s+([\s\S]*))?\s*$/.exec(line)
  if (!match) return undefined
  // The optional group is undefined at runtime when no argument was typed;
  // the lib types it as string, so the falsy branch carries that.
  return executeVoiceCommand(face, target, parseVoiceCommand(match[1] || ''))
}
