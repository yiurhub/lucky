/**
 * Lucky-persona plugin — owns the character card on the dsh side. The
 * session's persona binding resolves through lucky's persona facade
 * (config.json's personas map), and the card renders as a
 * `lucky:persona` prompt section assembled fresh every model step.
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
export const inject = ['systemPrompt'] as const;

/** Plugin configuration schema (no options — the card is self-owned). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

/** The persona slice the section renders (lucky's Persona, projected). */
interface PersonaCard {
  name: string;
  character?: string;
  traits?: string[];
  voice?: string;
}

/** Fallback when the facade is unreachable — keeps host-less dsh boots on a
 *  sane card. Once the facade resolves, the on-disk default persona takes
 *  this slot (it may carry character text the constant cannot know). */
const FALLBACK: PersonaCard = { name: 'LUCKY' };
/** Probe id that is never a session id — always resolves the default persona. */
const DEFAULT_PROBE = '__lucky_default__';
const LUCKY_ROOT = join(homedir(), '.lucky');
const REFRESH_MS = 60_000;

/** Project a facade Persona onto the card slice. */
function toCard(p: Partial<PersonaCard> | undefined): PersonaCard {
  return { name: String(p?.name ?? FALLBACK.name), character: p?.character, traits: p?.traits, voice: p?.voice };
}

/** Rendered `<persona>` text per session id — the sync view the section reads. */
const rendered = new Map<string, string>();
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
  return `<persona>\n${parts.join('\n')}\n</persona>\n\n${PET_DIRECTIVE}`;
}

/** Pet-surface behavioural contract (emotional vector for TTS/Live2D
 *  expressions, reply shape). Rides the system prompt section — never the
 *  user message — so every turn's user text stays exactly what the user
 *  typed. Modal-particle wording per persona lives in persona.json, not
 *  here. */
const PET_DIRECTIVE = `Strictly adhere to the top-level standard: the replies must include the emotional vector, and be concatenated for tts as needed

The reply must be summarized in 1-3 sentences, simple and clear

Using expressions and gestures in expressions can make interactions more vivid

Don't piece together fabricated emotional vectors in your reply`;

/** Re-resolve one session's card into the cache (failures keep the default). */
async function refresh(sid: string): Promise<void> {
  let card = defaultCard;
  try {
    card = await loadCard(sid);
  } catch {
    /* unreachable facade — keep the default card */
  }
  rendered.set(sid, renderCard(card));
}

/** Re-resolve every cached session (persona file edits ride this path). */
function refreshAll(): void {
  for (const sid of [...rendered.keys()]) void refresh(sid);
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
 * Plugin apply function — wires the facade loader, prewarms, and registers
 * the `lucky:persona` section (order 1: right after dsh's deployment persona).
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
      loadCard = async (sid: string): Promise<PersonaCard> =>
        toCard((await m.getSessionPersona(sid)) as Partial<PersonaCard> | undefined);
      listBoundSessions = async () => Object.keys(await m.listPersonaBindings());
      return m;
    });
    // Resolve the on-disk default card and prewarm every bound session, so
    // the FIRST assembly after a restart renders the session's own card (a
    // cold cache would otherwise render the fallback for that step).
    void facade
      .then(async (m) => {
        defaultCard = toCard((await m.getSessionPersona(DEFAULT_PROBE)) as Partial<PersonaCard> | undefined);
        await refreshBound();
      })
      .catch(() => {
        ctx.logger.warn('lucky-persona: persona facade unavailable — rendering the default card');
      });

    const watchers: Array<ReturnType<typeof watch>> = [];
    try {
      // Persona file edits: card text re-renders for every cached session.
      const charsDir = join(LUCKY_ROOT, 'characters');
      mkdirSync(charsDir, { recursive: true });
      watchers.push(watch(charsDir, { recursive: true }, () => refreshAll()));
      // Binding switches: config.json's personas map moves → re-resolve the
      // bound sessions (atomic write renames over config.json in this dir).
      watchers.push(
        watch(LUCKY_ROOT, (_event, filename) => {
          if (filename === 'config.json') void refreshBound();
        })
      );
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
        const sid = sidOf(context);
        if (sid === undefined) return renderCard(defaultCard);
        let text = rendered.get(sid);
        if (text === undefined) {
          // An unbound / never-prewarmed session renders the default card for
          // this step; the async facade read corrects the next assembly.
          text = renderCard(defaultCard);
          rendered.set(sid, text);
          void refresh(sid);
        }
        return text;
      },
    });
    return () => {
      for (const w of watchers) w.close();
      clearInterval(timer);
      dispose();
      rendered.clear();
    };
  }, 'lucky-persona.apply()');
}
