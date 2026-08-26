/**
 * Lucky-memory plugin — bridges lucky's native notes layer (MEMORY.md /
 * USER.md, `src/services/memory/memory-notes.ts`) onto dsh per the cookbook's
 * "Memory | section provider + tool" row:
 *
 *  - a `ctx.systemPrompt.context` entry injecting the notes block, so
 *    dsh-native agents see the same curated memory lucky's QueryEngine does;
 *  - a `lucky_memory` tool on `ctx.tools` exposing the same add/replace/
 *    remove/batch semantics as lucky's own `memory` tool.
 *
 * Storage stays in lucky's module — the plugin only calls its functions.
 * The snapshot is frozen per session inside the notes layer, so the prompt
 * prefix stays byte-stable for cache; a periodic refresh picks up other
 * sessions' snapshots without a restart.
 */

import type { Context } from '@deepseek-ai/cordis';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import z from '@deepseek-ai/schemastery';
import {
  applyBatch,
  addEntry,
  buildPromptBlock,
  ensureNotesDir,
  removeEntry,
  replaceEntry,
  type MemOp,
  type MemResult,
} from 'lucky/dist/services/memory/memory-notes.js';

/** Plugin name — must match the package name for dsh plugin loading. */
export const name = '@lucky/dsh-memory';

/** Dependencies injected by dsh before `apply` is called. */
export const inject = ['systemPrompt', 'tools'] as const;

/** Plugin configuration schema (no options — the notes store is lucky's own). */
export const Config = z.object({});
export interface ResolvedConfig extends Record<string, unknown> {}

/** Snapshot refresh cadence — new sessions' frozen snapshots appear here. */
const REFRESH_MS = 60_000;

/** Default session the context provider renders for. dsh-native agents have
 *  no lucky session binding yet; "main" carries the user's primary notes. */
const DEFAULT_SESSION = 'main';

const MEMORY_TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    target: {
      type: 'string',
      enum: ['memory', 'user'],
      description: "'memory' = your personal notes; 'user' = the user profile.",
    },
    action: {
      type: 'string',
      enum: ['add', 'replace', 'remove'],
      description: "Single-op action. Omit when using 'operations'.",
    },
    content: { type: 'string', description: 'Entry content. Required for add/replace (single-op).' },
    old_text: {
      type: 'string',
      description: 'Short unique substring identifying the whole entry to replace/remove (single-op).',
    },
    operations: {
      type: 'array',
      description:
        'Batch applied atomically in one call; char limit checked on the FINAL result. Preferred for multiple changes or consolidating to make room.',
      items: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'replace', 'remove'] },
          content: { type: 'string', description: 'Entry content for add/replace.' },
          old_text: { type: 'string', description: 'Substring identifying the entry for replace/remove.' },
        },
        required: ['action'],
      },
    },
  },
};

/**
 * Plugin apply function — registers the notes context section and the
 * management tool, both backed by lucky's notes module.
 */
export function apply(ctx: Context, _config: ResolvedConfig): void {
  ctx.effect(() => {
    try {
      ensureNotesDir();
    } catch {
      /* first write will mkdir */
    }

    // The provider must be synchronous → cached text refreshed on an interval.
    let notesText = '';
    const refresh = (): void => {
      try {
        notesText = buildPromptBlock(DEFAULT_SESSION) ?? '';
      } catch (e) {
        ctx.logger.warn(`lucky-memory: refresh failed: ${String(e)}`);
      }
    };
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    const disposeContext = ctx.systemPrompt.context({
      name: 'lucky:memory',
      order: 119,
      text: () => notesText,
    });

    const definition: ToolDefinition = {
      name: 'lucky_memory',
      description:
        'Save durable facts to persistent memory (MEMORY.md / USER.md) that survive across sessions. ' +
        'Memory is injected into every future turn as a frozen snapshot, so keep entries compact and high-signal. ' +
        "Make ALL changes in ONE call via an 'operations' array (each item: {action, content?, old_text?}) — the batch applies atomically " +
        'and the char limit is checked only on the FINAL result, so one call can free room AND add. ' +
        'old_text is a SHORT UNIQUE SUBSTRING identifying the WHOLE entry to replace/remove.',
      parameters: MEMORY_TOOL_PARAMETERS,
      output: {
        schema: {},
        render: (_args, value) => [
          { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) },
        ],
      },
      async execute(args) {
        const a = (typeof args === 'object' && args !== null ? args : {}) as {
          target?: 'memory' | 'user';
          action?: 'add' | 'replace' | 'remove';
          content?: string;
          old_text?: string;
          operations?: MemOp[];
        };
        const target = a.target ?? 'memory';
        let r: MemResult;
        if (a.operations?.length) r = applyBatch(target, a.operations);
        else if (a.action === 'add') r = addEntry(target, a.content ?? '');
        else if (a.action === 'replace') r = replaceEntry(target, a.old_text ?? '', a.content ?? '');
        else if (a.action === 'remove') r = removeEntry(target, a.old_text ?? '');
        else
          r = {
            ok: false,
            target,
            reason: 'empty',
            charCount: 0,
            charLimit: 0,
            note: 'provide action+content/old_text, or operations',
          };
        return JSON.stringify(r);
      },
    };
    const disposeTool = ctx.tools.register(definition);

    return () => {
      clearInterval(timer);
      disposeContext();
      disposeTool();
    };
  }, 'lucky-memory.apply()');
}
