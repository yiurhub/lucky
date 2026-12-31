/**
 * Lucky-persona plugin — owns the character card on the dsh side. The
 * session's persona binding resolves through lucky's persona facade
 * (config.json's personas map), and the card renders as a
 * `lucky:persona` prompt section assembled fresh every model step.
 *
 * The card carries the Live2D vocabulary every session needs — the expression
 * names and emotion-vector labels — so the model knows the avatar's
 * vocabulary whether or not the user's prompt mentions it.
 *
 * The operator's own instructions are not this plugin's: dsh loads
 * `$DSH_HOME/AGENTS.md` itself and renders it into every session's context.
 *
 * Section text providers are synchronous, so renders come from a per-session
 * cache: the facade is read eagerly at apply (default card + every bound
 * session), so the first assembly after a restart already carries the
 * session's own card. The character dir is watched (fs.watch) so a
 * persona.json edit re-renders, and `~/.lucky/config.json` is watched so a
 * binding switch applies on the next assembly.
 */

import { mkdirSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { getLuckyDir } from '@lucky/home-paths'
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { ClickAction, Persona } from '@lucky/settings'

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-persona'

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['systemPrompt'] as const

/** Plugin configuration schema (no options — the card is self-owned). */
export const Config = z.object({})
export interface ResolvedConfig extends Record<string, unknown> {}

/** The card slice the section renders: the persona fields the card shows,
 *  plus the Live2D vocabulary lifted out of `live2d_config` (where the
 *  persona stores it) — `expressions` flattened to just the names, and the
 *  click reactions whole. Both contracts come from lucky's own schema. */
interface PersonaCard extends Pick<Persona, 'name' | 'character' | 'traits' | 'voice' | 'emotionVector'> {
  expressions?: string[]
  clickActions?: Record<string, ClickAction>
}

/** Fallback when the facade is unreachable — keeps host-less dsh boots on a
 *  sane card. Once the facade resolves, the on-disk default persona takes
 *  this slot (it may carry character text the constant cannot know). */
const FALLBACK: PersonaCard = { name: 'LUCKY' }
/** Probe id that is never a session id — always resolves the default persona. */
const DEFAULT_PROBE = '__lucky_default__'
const LUCKY_ROOT = getLuckyDir()
/** Coalesce a burst of watcher events (an atomic save reports several). */
const WATCH_DEBOUNCE_MS = 150

/** config.json and the temp names its atomic write uses — the rest of the
 *  lucky home (usage.db and its WAL) must not trigger a card re-read. */
function isConfigFile(name: string | Buffer | null): boolean {
  if (name === null) return true
  const s = name.toString()
  return s === 'config.json' || s.startsWith('config.json.')
}

/** Every expression registered by the persona, whichever form the config
 *  uses: a flat array, or a map of category → names (both unioned). */
function flattenExpressions(e: unknown): string[] {
  if (Array.isArray(e)) return e.filter((x): x is string => typeof x === 'string')
  if (e && typeof e === 'object') return Object.values(e as Record<string, unknown>).flatMap(flattenExpressions)
  return []
}

/** Project the facade's Persona onto the card slice. The file behind it is
 *  hand-editable and read as plain JSON, so a missing field is defaulted here
 *  rather than trusted. */
function toCard(p: Persona): PersonaCard {
  const cfg = p.live2d_config
  return {
    name: p.name,
    character: p.character,
    traits: p.traits,
    voice: p.voice,
    expressions: flattenExpressions(cfg?.expressions),
    emotionVector: Array.isArray(p.emotionVector) ? p.emotionVector.filter(t => typeof t === 'string') : [],
    clickActions: cfg?.clickActions,
  }
}

/** Card cache per session id — the sync view the section reads. */
const cards = new Map<string, PersonaCard>()
/** The card sessions without a binding render. */
let defaultCard: PersonaCard = FALLBACK
/** Card loader; swapped for the facade at apply, defaultCard until then. */
let loadCard: (sid: string) => Promise<PersonaCard> = () => Promise.resolve(defaultCard)
/** Bound-session ids per the facade; empty until apply swaps it in. */
let listBoundSessions: () => Promise<string[]> = () => Promise.resolve([])

/** Identity line, optional Character/Traits/Voice blocks, in-character
 *  reminder. */
function renderCard(p: PersonaCard): string {
  const parts = [
    `You are roleplaying as: ${p.name}`,
    p.character ? `## Character\n${p.character}` : '',
    p.traits?.length ? `## Personality Traits\n${p.traits.map(t => `- ${t}`).join('\n')}` : '',
    p.voice ? `## Voice\n${p.voice}` : '',
    'Always stay in character.',
  ].filter(Boolean)
  return `<persona>\n${parts.join('\n')}\n</persona>`
}

/** A titled block, or '' when there is nothing to put under the title. */
function block(name: string, body: string): string {
  return body ? `## ${name}\n${body}` : ''
}

/** The vocabulary every session sees whether or not a prompt mentions it: the
 *  expression names, then the emotion-vector labels, each block only when the
 *  persona has one. Click reactions stay out — the renderer fires them
 *  client-side on touch and the model never authors them. */
function runtimeAppend(p: PersonaCard): string {
  const expressions = block(
    'Available Expressions (call live2d_expression with the name)',
    p.expressions?.length ? `- ${p.expressions.join(', ')}` : '',
  )
  const emotionVector = block(
    'Emotion Vector Label (use inline in replies when natural)',
    p.emotionVector?.length ? p.emotionVector.map(t => `- ${t}`).join('\n') : '',
  )
  return [expressions, emotionVector].filter(Boolean).join('\n\n')
}

/** The card for one assembly's session, filling the cache on a miss (the
 *  async read corrects the next assembly) and falling back to the default. */
function cardFor(context: AssembleContext): PersonaCard {
  const sid = sidOf(context)
  if (sid === undefined) return defaultCard
  const card = cards.get(sid)
  if (card !== undefined) return card
  cards.set(sid, defaultCard)
  void refresh(sid)
  return defaultCard
}

/** Re-resolve one session's card into the cache (failures keep the default). */
async function refresh(sid: string): Promise<void> {
  let card = defaultCard
  try {
    card = await loadCard(sid)
  } catch {
    /* unreachable facade — keep the default card */
  }
  cards.set(sid, card)
}

/** Re-resolve the disk default card (persona file edits ride this path). */
async function refreshDefault(): Promise<void> {
  try {
    defaultCard = await loadCard(DEFAULT_PROBE)
  } catch {
    /* unreachable facade — keep the last card */
  }
}

/** Re-resolve every cached session (persona file edits ride this path). */
function refreshAll(): void {
  void refreshDefault()
  for (const sid of [...cards.keys()]) void refresh(sid)
}

/** (Re)resolve every config-bound session — binding changes ride this path. */
async function refreshBound(): Promise<void> {
  try {
    const sids = await listBoundSessions()
    await Promise.all(sids.map(refresh))
  } catch {
    /* unreachable facade — nothing to refresh */
  }
}

/** The assembling agent's session id, when the assembly has one (dsh-agent
 *  passes the agent as extra assemble context; global assemblies render the
 *  default card). */
function sidOf(context: AssembleContext): string | undefined {
  const id = (context as { agent?: { id?: unknown } }).agent?.id
  return typeof id === 'string' ? id : undefined
}

/**
 * Plugin apply function — wires the facade loader, prewarms, and registers the
 * `lucky:persona` section (order 1: right after dsh's deployment persona).
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    // One facade import feeds the card loader, the binding enumeration, and
    // the default-card resolution.
    const facade = (
      import('@lucky/persona') as Promise<{
        getSessionPersona: (sid: string) => Promise<Persona>
        listPersonaBindings: () => Promise<Record<string, string>>
      }>
    ).then((m) => {
      loadCard = async (sid: string): Promise<PersonaCard> => toCard(await m.getSessionPersona(sid))
      listBoundSessions = async () => Object.keys(await m.listPersonaBindings())
      return m
    })
    // Resolve the on-disk default card and prewarm every bound session, so
    // the FIRST assembly after a restart renders the session's own card (a
    // cold cache would otherwise render the fallback for that step).
    void facade
      .then(async (m) => {
        defaultCard = toCard(await m.getSessionPersona(DEFAULT_PROBE))
        await refreshBound()
      })
      .catch(() => {
        ctx.logger.warn('lucky-persona: persona facade unavailable — rendering the default card')
      })
    let disposed = false
    let cardsTimer: NodeJS.Timeout | undefined
    let bindingsTimer: NodeJS.Timeout | undefined
    const scheduleCards = (): void => {
      if (disposed) return
      if (cardsTimer !== undefined) clearTimeout(cardsTimer)
      cardsTimer = setTimeout(() => {
        cardsTimer = undefined
        refreshAll()
      }, WATCH_DEBOUNCE_MS)
      cardsTimer.unref()
    }
    const scheduleBindings = (): void => {
      if (disposed) return
      if (bindingsTimer !== undefined) clearTimeout(bindingsTimer)
      bindingsTimer = setTimeout(() => {
        bindingsTimer = undefined
        void refreshBound()
      }, WATCH_DEBOUNCE_MS)
      bindingsTimer.unref()
    }
    const watchers: FSWatcher[] = []
    const addWatch = (path: string, recursive: boolean, onChange: (name: string | Buffer | null) => void): void => {
      try {
        const watcher = watch(path, { recursive, persistent: false }, (_event, name) => { onChange(name) })
        watcher.on('error', (e) => {
          ctx.logger.warn(`lucky-persona: watch failed (${path}): ${String(e)}`)
          watcher.close()
        })
        watchers.push(watcher)
      } catch (e) {
        ctx.logger.warn(`lucky-persona: watch failed (${path}): ${String(e)}`)
      }
    }
    try {
      // Persona file edits: card text re-renders for every cached session.
      const charsDir = join(LUCKY_ROOT, 'characters')
      mkdirSync(charsDir, { recursive: true })
      addWatch(charsDir, true, () => { scheduleCards() })
      // Binding switches: config.json's personas map moves → re-resolve the
      // bound sessions. The filter admits the atomic write's temp name because
      // a rename reports it as often as the target on Windows.
      addWatch(LUCKY_ROOT, false, (name) => { if (isConfigFile(name)) scheduleBindings() })
    } catch (e) {
      ctx.logger.warn(`lucky-persona: character dir watch failed: ${String(e)}`)
    }
    const dispose = ctx.systemPrompt.section({
      name: 'lucky:persona',
      order: 1,
      text: (context) => {
        const card = cardFor(context)
        const append = runtimeAppend(card)
        const text = renderCard(card)
        return append ? `${text}\n\n${append}` : text
      },
      // Persona copy is authored text, not a prompt template.
      interpolate: false,
    })
    return () => {
      disposed = true
      if (cardsTimer !== undefined) clearTimeout(cardsTimer)
      if (bindingsTimer !== undefined) clearTimeout(bindingsTimer)
      for (const w of watchers) w.close()
      dispose()
      cards.clear()
    }
  }, 'lucky-persona.apply()')
}
