/**
 * Lucky-knowledge plugin — injects lucky's knowledge base (facts + doc
 * listing, `src/services/memory/knowledge.ts`) into the dsh system-prompt
 * assembly as a dynamic context section, so dsh-native agents (the agent-loop
 * path, Code Mode SDKs) see the same knowledge lucky's QueryEngine injects.
 *
 * The knowledge service stays the single data source — this plugin only
 * reads `loadKnowledgeContext()`; management stays on lucky's API. The
 * prompt provider must be synchronous, so the text is cached in the plugin
 * and refreshed on load + on an interval (edits to ~/.lucky/knowledge land
 * on the next refresh, no restart).
 */

import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-system-prompt';
import z from '@deepseek-ai/schemastery';
import { loadKnowledgeContext } from 'lucky/dist/services/memory/knowledge.js';
import logger from 'lucky/dist/utils/logger.js';

const log = logger('lucky-knowledge-plugin');

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-knowledge';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['systemPrompt'] as const;

/** Plugin configuration schema (no options — the KB dir is lucky's own). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

/** Cache refresh cadence — picks up knowledge edits without a restart. */
const REFRESH_MS = 60_000;

/**
 * Plugin apply function — called by dsh when the bundle loads. Registers the
 * `lucky:knowledge` context section backed by the refreshed cache.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    let knowledgeText = '';
    const refresh = (): void => {
      loadKnowledgeContext()
        .then((text) => {
          knowledgeText = text;
        })
        .catch((e: any) => log.warn({ err: e?.message }, 'knowledge refresh failed'));
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    const dispose = ctx.systemPrompt.context({
      name: 'lucky:knowledge',
      order: 118,
      text: () => knowledgeText,
    });
    return () => {
      clearInterval(timer);
      dispose();
    };
  }, 'lucky-knowledge.apply()');
}
