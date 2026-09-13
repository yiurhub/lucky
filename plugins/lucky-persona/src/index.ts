/**
 * Lucky-persona plugin — owns the character card on the dsh side. The
 * session's persona binding resolves through lucky's persona facade
 * (config.json's personas map), and the card renders as a
 * `lucky:persona` prompt section assembled fresh every model step.
 *
 * The card carries the Live2D vocabulary every session needs — the expression
 * names and emotion-vector labels, appended exactly as the retired
 * client-side runtime block did — so the model knows the avatar's vocabulary
 * whether or not the user's prompt mentions it.
 *
 * The same card backs the persona prompt variables (`{{persona_name}}` …), so
 * the user prompt — this plugin's `lucky-persona` settings namespace, rendered
 * as the `lucky:persona-prompt` section — can reference the persona's own text
 * and that vocabulary deliberately. Every variable resolves to a string (empty
 * when the persona has nothing to say), because dsh's interpolation is strict.
 *
 * Section text providers are synchronous, so renders come from a per-session
 * cache: the facade is read eagerly at apply (default card + every bound
 * session), so the first assembly after a restart already carries the
 * session's own card. The character dir is watched (fs.watch) so a
 * persona.json edit re-renders immediately, and `~/.lucky/config.json` is
 * watched so a binding switch applies on the next assembly instead of the
 * next interval tick.
 */

import { mkdirSync, watch } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt';
import type { Context } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-persona';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['systemPrompt', 'settings'] as const;

/** Plugin configuration schema (no options — the card is self-owned). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

/** One click reaction of a Live2D part (lucky's ClickActionSchema, projected). */
interface ClickAction {
  expressions?: string[];
  params?: string[];
  value?: number;
  durationMs?: number;
}

/** The persona slice the card and its variables render (lucky's Persona,
 *  projected). */
interface PersonaCard {
  name: string;
  character?: string;
  traits?: string[];
  voice?: string;
  expressions?: string[];
  emotionVector?: string[];
  clickActions?: Record<string, ClickAction>;
}

/** The facade's shape for the fields read here — the persona service hands
 *  over lucky's whole Persona, of which only these are consumed. */
interface FacadePersona {
  name?: unknown;
  character?: string;
  traits?: string[];
  voice?: string;
  emotionVector?: string[];
  live2d_config?: { expressions?: unknown; clickActions?: Record<string, ClickAction> };
}

/** The persona attributes a user prompt may reference, by dsh variable name
 *  (`[a-z][a-z0-9_]*` — dots are not legal in a reference). */
const PERSONA_VARIABLES = [
  'persona_name',
  'persona_character',
  'persona_traits',
  'persona_voice',
  'persona_expressions',
  'persona_emotion_vector',
  'persona_click_actions',
] as const;
type PersonaVariable = (typeof PERSONA_VARIABLES)[number];

/** Fallback when the facade is unreachable — keeps host-less dsh boots on a
 *  sane card. Once the facade resolves, the on-disk default persona takes
 *  this slot (it may carry character text the constant cannot know). */
const FALLBACK: PersonaCard = { name: 'LUCKY' };
/** Probe id that is never a session id — always resolves the default persona. */
const DEFAULT_PROBE = '__lucky_default__';
const LUCKY_ROOT = join(homedir(), '.lucky');
const REFRESH_MS = 60_000;

/** Every expression registered by the persona, whichever form the config
 *  uses: a flat array, or a map of category → names (both unioned). */
function flattenExpressions(e: unknown): string[] {
  if (Array.isArray(e)) return e.filter((x): x is string => typeof x === 'string');
  if (e && typeof e === 'object') return Object.values(e as Record<string, unknown>).flatMap(flattenExpressions);
  return [];
}

/** Project a facade Persona onto the card slice. */
function toCard(p: FacadePersona | undefined): PersonaCard {
  const cfg = p?.live2d_config;
  return {
    name: String(p?.name ?? FALLBACK.name),
    character: p?.character,
    traits: p?.traits,
    voice: p?.voice,
    expressions: flattenExpressions(cfg?.expressions),
    emotionVector: Array.isArray(p?.emotionVector) ? p.emotionVector.filter((t) => typeof t === 'string') : [],
    clickActions: cfg?.clickActions,
  };
}

/** Card cache per session id — the sync view the section and variables read. */
const cards = new Map<string, PersonaCard>();
/** The card sessions without a binding render. */
let defaultCard: PersonaCard = FALLBACK;
/** Card loader; swapped for the facade at apply, defaultCard until then. */
let loadCard: (sid: string) => Promise<PersonaCard> = async () => defaultCard;
/** Bound-session ids per the facade; empty until apply swaps it in. */
let listBoundSessions: () => Promise<string[]> = async () => [];

/** Same template semantics as the legacy persona prompt: identity line,
 *  optional Character/Traits/Voice blocks, in-character reminder. */
function renderCard(p: PersonaCard): string {
  const parts = [
    `You are roleplaying as: ${p.name}`,
    p.character ? `## Character\n${p.character}` : '',
    p.traits?.length ? `## Personality Traits\n${p.traits.map((t) => `- ${t}`).join('\n')}` : '',
    p.voice ? `## Voice\n${p.voice}` : '',
    'Always stay in character.',
  ].filter(Boolean);
  return `<persona>\n${parts.join('\n')}\n</persona>`;
}

/** A titled block, or '' when there is nothing to put under the title. */
function block(name: string, body: string): string {
  return body ? `## ${name}\n${body}` : '';
}

/** The card as prompt variables. Each value is a rendered block or '' — never
 *  `undefined`, which dsh's strict interpolation would throw on. */
function variables(p: PersonaCard): Record<PersonaVariable, string> {
  const expressions = p.expressions ?? [];
  const clicks = Object.entries(p.clickActions ?? {}).filter(([, a]) => a?.expressions?.length || a?.params?.length);
  return {
    persona_name: p.name,
    persona_character: p.character ?? '',
    persona_traits: block('Personality Traits', p.traits?.length ? `- ${p.traits.join('\n- ')}` : ''),
    persona_voice: block('Voice', p.voice ?? ''),
    persona_expressions: block(
      'Available Expressions (call live2d_expression with the name)',
      expressions.length ? `- ${expressions.join(', ')}` : ''
    ),
    persona_emotion_vector: block(
      'Emotion Vector Label (use inline in replies when natural)',
      p.emotionVector?.length ? p.emotionVector.map((t) => `- ${t}`).join('\n') : ''
    ),
    persona_click_actions: block(
      'Click Reactions (managed client-side)',
      clicks
        .map(([partId, a]) => {
          const bits: string[] = [];
          if (a.expressions?.length) bits.push(`expressions=[${a.expressions.join(', ')}]`);
          if (a.params?.length) {
            const hold = a.durationMs ? ` for ${a.durationMs}ms` : '';
            bits.push(`params=[${a.params.join(', ')}]=${a.value ?? '?'}${hold}`);
          }
          return `- ${partId}: ${bits.join('; ')}`;
        })
        .join('\n')
    ),
  };
}

/** The vocabulary every session sees whether or not the prompt references it:
 *  the expression names, then the emotion-vector labels, each block only when
 *  the persona has one. Click reactions stay out — the renderer fires them
 *  client-side on touch and the model never authors them. */
function runtimeAppend(p: PersonaCard): string {
  const vars = variables(p);
  return [vars.persona_expressions, vars.persona_emotion_vector].filter(Boolean).join('\n\n');
}

/** The card for one assembly's session, filling the cache on a miss (the
 *  async read corrects the next assembly) and falling back to the default. */
function cardFor(context: AssembleContext): PersonaCard {
  const sid = sidOf(context);
  if (sid === undefined) return defaultCard;
  const card = cards.get(sid);
  if (card !== undefined) return card;
  cards.set(sid, defaultCard);
  void refresh(sid);
  return defaultCard;
}

/** Re-resolve one session's card into the cache (failures keep the default). */
async function refresh(sid: string): Promise<void> {
  let card = defaultCard;
  try {
    card = await loadCard(sid);
  } catch {
    /* unreachable facade — keep the default card */
  }
  cards.set(sid, card);
}

/** Re-resolve every cached session (persona file edits ride this path). */
function refreshAll(): void {
  for (const sid of [...cards.keys()]) void refresh(sid);
}

/** (Re)resolve every config-bound session — binding changes ride this path. */
async function refreshBound(): Promise<void> {
  try {
    const sids = await listBoundSessions();
    await Promise.all(sids.map(refresh));
  } catch {
    /* unreachable facade — nothing to refresh */
  }
}

/** The assembling agent's session id, when the assembly has one (dsh-agent
 *  passes the agent as extra assemble context; global assemblies render the
 *  default card). */
function sidOf(context: AssembleContext): string | undefined {
  const id = (context as { agent?: { id?: unknown } }).agent?.id;
  return id === undefined || id === null ? undefined : String(id);
}

/**
 * Plugin apply function — wires the facade loader, prewarms, and registers the
 * `lucky:persona` section (order 1: right after dsh's deployment persona),
 * the `lucky:persona-prompt` section (order 2) carrying the user prompt, and
 * the persona variables that prompt interpolates.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    // One facade import feeds the card loader, the binding enumeration, and
    // the default-card resolution.
    const facade = (
      import('lucky/dist/services/persona/persona.js') as Promise<{
        getSessionPersona: (sid: string) => Promise<unknown>;
        listPersonaBindings: () => Promise<Record<string, string>>;
      }>
    ).then((m) => {
      loadCard = async (sid: string): Promise<PersonaCard> => toCard((await m.getSessionPersona(sid)) as FacadePersona);
      listBoundSessions = async () => Object.keys(await m.listPersonaBindings());
      return m;
    });
    // Resolve the on-disk default card and prewarm every bound session, so
    // the FIRST assembly after a restart renders the session's own card (a
    // cold cache would otherwise render the fallback for that step).
    void facade
      .then(async (m) => {
        defaultCard = toCard((await m.getSessionPersona(DEFAULT_PROBE)) as FacadePersona);
        await refreshBound();
      })
      .catch(() => {
        ctx.logger.warn('lucky-persona: persona facade unavailable — rendering the default card');
      });
    // The user prompt is this plugin's own settings namespace: dsh resolves the
    // schema default, the composition base and the user layer, and `get()` is
    // read at each assembly, so a save applies to the next turn with no watcher
    // of our own. The value lives in dsh's user document — lucky keeps no copy.
    const promptScope = ctx.settings.register('lucky-persona', z.object({ prompt: z.string().default('') }), {
      applies: 'live',
    });

    const watchers: Array<ReturnType<typeof watch>> = [];
    try {
      // Persona file edits: card text re-renders for every cached session.
      const charsDir = join(LUCKY_ROOT, 'characters');
      mkdirSync(charsDir, { recursive: true });
      watchers.push(watch(charsDir, { recursive: true }, () => refreshAll()));
      // Binding switches: config.json's personas map moves → re-resolve the
      // bound sessions. The filter is deliberately not filename-based: an
      // atomic write reports its temp name as often as the target on Windows,
      // and a missed rename would leave a session rendering the previous card
      // until the next interval tick.
      watchers.push(watch(LUCKY_ROOT, () => void refreshBound()));
    } catch (e) {
      ctx.logger.warn(`lucky-persona: character dir watch failed: ${String(e)}`);
    }
    // Belt-and-braces for watcher misses: re-resolve bindings + cards.
    const timer = setInterval(() => {
      void refreshBound().then(refreshAll);
    }, REFRESH_MS);
    const dispose = ctx.systemPrompt.section({
      name: 'lucky:persona',
      order: 1,
      text: (context) => {
        const card = cardFor(context);
        const append = runtimeAppend(card);
        const text = renderCard(card);
        return append ? `${text}\n\n${append}` : text;
      },
    });
    // The user's own prompt, right behind the card. Empty text contributes
    // nothing (dsh drops empty sections), so an unconfigured lucky adds none.
    const disposePrompt = ctx.systemPrompt.section({
      name: 'lucky:persona-prompt',
      order: 2,
      text: () => promptScope.get().prompt,
    });
    // Persona attributes referenced from that prompt. Synchronous view of the
    // same per-session card cache, so prompt and card can never disagree.
    const variableDisposers = PERSONA_VARIABLES.map((variable) =>
      ctx.systemPrompt.variable(variable, (context) => variables(cardFor(context))[variable])
    );
    return () => {
      for (const w of watchers) w.close();
      clearInterval(timer);
      dispose();
      disposePrompt();
      for (const d of variableDisposers) d();
      cards.clear();
    };
  }, 'lucky-persona.apply()');
}
