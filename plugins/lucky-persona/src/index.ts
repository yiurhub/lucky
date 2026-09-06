/**
 * Lucky-persona plugin — owns the character card on the dsh side. The
 * session's persona binding resolves through lucky's persona facade
 * (config.json's personas map), and the card renders as a
 * `lucky:persona` prompt section assembled fresh every turn.
 *
 * Section text providers are synchronous, so renders come from a per-session
 * cache warmed by an async facade read; a cold session renders the default
 * card for that turn and corrects on the next assembly. The character dir is
 * watched (fs.watch) so a user-edited persona.json re-renders immediately,
 * and a slow interval re-resolves bindings the watcher cannot see.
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

/** Fallback when the facade is unreachable or the session has no binding —
 *  lucky's default card, inlined so the plugin never hard-depends on the
 *  lucky install (host-less dsh boots still get a sane section). */
const FALLBACK: PersonaCard = { name: 'LUCKY' };
const REFRESH_MS = 60_000;

/** Rendered `<persona>` text per session id — the sync view the section reads. */
const rendered = new Map<string, string>();
/** Card loader; swapped for the facade at apply, FALLBACK until then. */
let loadCard: (sid: string) => Promise<PersonaCard> = async () => FALLBACK;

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

/** Re-resolve one session's card into the cache (failures keep the default). */
async function refresh(sid: string): Promise<void> {
  let card = FALLBACK;
  try {
    card = await loadCard(sid);
  } catch {
    /* unreachable facade — keep the default card */
  }
  rendered.set(sid, renderCard(card));
}

/** Re-resolve every cached session (binding changes ride this path). */
function refreshAll(): void {
  for (const sid of [...rendered.keys()]) void refresh(sid);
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
    loadCard = async (sid: string): Promise<PersonaCard> => {
      const { getSessionPersona } = (await import('lucky/dist/services/persona/persona.js')) as {
        getSessionPersona: (sid: string) => Promise<unknown>;
      };
      const p = (await getSessionPersona(sid)) as Partial<PersonaCard> | undefined;
      return { name: String(p?.name ?? FALLBACK.name), character: p?.character, traits: p?.traits, voice: p?.voice };
    };
    // dsh plugin loading offers no sid at apply; the facade import above is
    // the first await of the first refresh, so nothing can defer it further.
    void import('lucky/dist/services/persona/persona.js').catch(() => {
      ctx.logger.warn('lucky-persona: persona facade unavailable — rendering the default card');
    });

    let watcher: ReturnType<typeof watch> | undefined;
    try {
      const charsDir = join(homedir(), '.lucky', 'characters');
      mkdirSync(charsDir, { recursive: true });
      watcher = watch(charsDir, { recursive: true }, () => refreshAll());
    } catch (e) {
      ctx.logger.warn(`lucky-persona: character dir watch failed: ${String(e)}`);
    }
    const timer = setInterval(refreshAll, REFRESH_MS);
    const dispose = ctx.systemPrompt.section({
      name: 'lucky:persona',
      order: 1,
      text: (context) => {
        const sid = sidOf(context);
        if (sid === undefined) return renderCard(FALLBACK);
        let text = rendered.get(sid);
        if (text === undefined) {
          // A cold session renders the default card for this turn; the async
          // facade read (config.json binding) corrects the next assembly.
          text = renderCard(FALLBACK);
          rendered.set(sid, text);
          void refresh(sid);
        }
        return text;
      },
    });
    return () => {
      watcher?.close();
      clearInterval(timer);
      dispose();
      rendered.clear();
    };
  }, 'lucky-persona.apply()');
}
