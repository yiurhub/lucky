/**
 * Lucky-knowledge plugin — injects lucky's knowledge base into the dsh system
 * prompt. The base is lucky's own (flat files under ~/.lucky/knowledge) and the
 * text comes from lucky's renderer, re-read on a timer, so an edit on disk
 * reaches the next turn with no second copy to keep in sync.
 */

import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-system-prompt';
import z from '@deepseek-ai/schemastery';

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-knowledge';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['systemPrompt'] as const;

/** Plugin configuration schema (no options — the base is lucky's own). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

const DEFAULT_CHAR = 'lucky';
const REFRESH_MS = 60_000;

/** Cached prompt text (the context provider must be synchronous). */
let knowledgeText = '';

/** lucky's knowledge renderer — resolved from lucky's own install, which the
 *  host mounts for the plugin closure (no package edge, no second reader). */
let render: ((charId: string) => Promise<string>) | undefined;

/** Re-read the base into the prompt cache. */
async function refresh(ctx: Context, alive: () => boolean): Promise<void> {
  try {
    render ??= (await import('lucky/dist/services/memory/knowledge.js')).loadKnowledgeContext;
    const text = await render(DEFAULT_CHAR);
    if (alive()) knowledgeText = text;
  } catch (e) {
    ctx.logger.warn(`lucky-knowledge: knowledge read failed: ${String(e)}`);
  }
}

/** Plugin apply function — publishes the refreshed text as a context section. */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    let disposed = false;
    const alive = (): boolean => !disposed;
    void refresh(ctx, alive);
    const timer = setInterval(() => void refresh(ctx, alive), REFRESH_MS);
    const dispose = ctx.systemPrompt.context({
      name: 'lucky:knowledge',
      order: 118,
      text: () => knowledgeText,
    });
    return () => {
      disposed = true;
      clearInterval(timer);
      dispose();
    };
  }, 'lucky-knowledge.apply()');
}
