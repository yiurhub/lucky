// Frontend-built system-prompt block for persona runtime vocabulary.
// Replaces the backend `buildPersonaPrompt`'s dropped {expressions} /
// {emotionVector} slots: the renderer is now the source of truth for
// what the LLM sees about Live2D's available vocabulary, and ships
// the block via chat's `system` field on every turn.

import type { Persona } from '@shared/types';

interface ClickAction {
  expressions?: string[];
  params?: string[];
  value?: number;
  durationMs?: number;
}

function flattenExpressions(e: unknown): string[] {
  if (Array.isArray(e)) return e as string[];
  if (e && typeof e === 'object') return Object.values(e as Record<string, string[]>).flat();
  return [];
}

/** Build a `{*}` template-fill dictionary from a persona. Unknown keys
 *  stay undefined so the renderer can warn / strip rather than emit
 *  literal `{placeholder}` strings the LLM would see. */
export interface TemplateContext {
  name: string;
  character: string;
  traits: string[];
  voice: string;
  expressions: string;
  emotionVector: string;
  clickActions: string;
  /** Catch-all map for any extra `{*}` keys we don't know about. */
  rest: Record<string, string>;
}

function section(name: string, body: string): string {
  return body ? `## ${name}\n${body}` : '';
}

export function buildTemplateContext(persona: Persona | null | undefined): TemplateContext {
  const p = persona ?? null;
  const expressions = flattenExpressions(p?.live2d_config?.expressions);
  const emotionVector = Array.isArray(p?.emotionVector) ? p!.emotionVector! : [];
  const clickActions = (p?.live2d_config?.clickActions ?? {}) as Record<string, ClickAction>;
  const clickEntries = Object.entries(clickActions).filter(
    ([, v]) => v && (Array.isArray(v.expressions) || Array.isArray(v.params))
  );
  const traits = Array.isArray(p?.traits) ? p!.traits! : [];

  return {
    name: p?.name ?? '',
    character: p?.character ?? '',
    traits,
    voice: p?.voice ?? '',
    expressions: section(
      'Available Expressions (call live2d_expression with the name)',
      expressions.length > 0 ? `- ${expressions.join(', ')}` : ''
    ),
    emotionVector: section(
      'Emotion Vector Label (use inline in replies when natural)',
      emotionVector.length > 0 ? emotionVector.map((t) => `- ${t}`).join('\n') : ''
    ),
    clickActions: section(
      'Click Reactions (managed client-side)',
      clickEntries.length > 0
        ? clickEntries
            .map(([partId, a]) => {
              const bits: string[] = [];
              if (a.expressions?.length) bits.push(`expressions=[${a.expressions.join(', ')}]`);
              if (a.params?.length) {
                bits.push(
                  `params=[${a.params.join(', ')}]=${a.value ?? '?'}${a.durationMs ? ` for ${a.durationMs}ms` : ''}`
                );
              }
              return `- ${partId}: ${bits.join('; ')}`;
            })
            .join('\n')
        : ''
    ),
    rest: {
      traits: traits.length > 0 ? `## Personality Traits\n- ${traits.join('\n- ')}` : '',
      voice: p?.voice ? `## Voice\n${p.voice}` : '',
      character: p?.character ? `## Character\n${p.character}` : '',
    },
  };
}

/** Replace every `{key}` in `template` with the matching field on
 *  `ctx`. Unknown placeholders are stripped (silently dropped) so a
 *  half-typed draft doesn't leak literal `{...}` to the LLM. Whitespace
 *  inside the braces is tolerated: `{ name }` and `{name}` are the same. */
export function fillTemplate(template: string, ctx: TemplateContext): string {
  if (!template) return '';
  return template.replace(/\{([a-zA-Z_][\w.-]*)\s*\}/g, (full, key: string) => {
    // `rest` keys are pre-formatted strings (e.g. `traits` joined into
    // "## Personality Traits\n- …") — always prefer them over raw ctx
    // fields, where `traits` is still `string[]` and would pass through
    // as the literal placeholder text.
    if (key in ctx.rest) return ctx.rest[key];
    if (key in ctx) {
      const v = (ctx as unknown as Record<string, unknown>)[key];
      return typeof v === 'string' ? v : '';
    }
    return '';
  });
}

/** Compose the runtime system block for the current persona. Empty
 *  string when there's nothing to say — backend's persona prompt
 *  already handles identity; this is purely the runtime vocabulary.
 *  Click reactions are intentionally omitted — the renderer fires them
 *  client-side on touch and the LLM has no business authoring them. */
export function buildPersonaRuntimePrompt(persona: Persona | null | undefined): string {
  const ctx = buildTemplateContext(persona);
  return [ctx.expressions, ctx.emotionVector].filter((s) => s.length > 0).join('\n\n');
}

/** Merge the user's settings.systemPrompt with the persona runtime
 *  block. User prompt first (with `{*}` placeholders substituted from
 *  the persona), then the auto-built runtime vocabulary. Both end up
 *  in the `system` field the backend slots into its `{caller}` template
 *  position. Either may be empty; the merge collapses down to whichever
 *  side has content. Click reactions are dropped here too — same
 *  rationale as `buildPersonaRuntimePrompt`. */
export function mergeSystemPrompt(userPrompt: string, persona: Persona | null | undefined): string {
  const ctx = buildTemplateContext(persona);
  const a = fillTemplate((userPrompt ?? '').trim(), ctx).trim();
  const b = [ctx.expressions, ctx.emotionVector].filter((s) => s.length > 0).join('\n\n');
  if (a && b) return `${a}\n\n${b}`;
  return a || b;
}
