// Write tool (CC FileWriteTool/prompt.ts getWriteToolDescription verbatim).
// Renamed `path` → `file_path` for CC alignment. Same whole-file overwrite
// semantics; lines/content size is uncapped to match CC's contract.
import { z } from 'zod';
import { resolveToolPath } from '../shared/paths.js';
import { lcTool, ToolMeta, InteractiveType } from '@/agents/core/tool.js';
import { writeFile } from '@/services/filesystem/filesystem.js';
import { DEFAULT_SESSION } from '@/agents/core/state.js';
import { loadConfig } from '@/config/index.js';
import { getPlansDirectory } from '@/utils/plans.js';

const WRITE_DESCRIPTION =
  'Writes a file to the local filesystem.\n\n' +
  'Usage:\n' +
  '- This tool will overwrite the existing file if there is one at the provided path.\n' +
  "- If this is an existing file, you MUST use the Read tool first to read the file's contents. This tool will fail if you did not read the file first.\n" +
  '- Prefer the Edit tool for modifying existing files — it only sends the diff. Only use this tool to create new files or for complete rewrites.\n' +
  '- NEVER create documentation files (*.md) or README files unless explicitly requested by the User.\n' +
  '- Only use emojis if the user explicitly requests it. Avoid writing emojis to files unless asked.\n' +
  '- Each write is saved as a versioned snapshot for rollback unless `noGit` is set. Parent directories are created as needed.';

const writeSchema = z.object({
  file_path: z.string().describe('The absolute path to the file to write (will be overwritten if it exists).'),
  content: z.string().describe('The text content to write to the file.'),
  noGit: z
    .boolean()
    .optional()
    .describe('If true, skip automatic snapshot for this write. Use for temporary or intermediate files.'),
});

export const writeTool = ToolMeta({
  displayKeys: ['file_path'],
  showDiff: true,
  mutates: true,
  interactive: InteractiveType.ToolApproval,
  riskLevel: 'medium',
})(
  lcTool(
    async ({ file_path, content, noGit }, config?: any) => {
      const sid = config?.configurable?.sessionId || DEFAULT_SESSION;
      const resolved = resolveToolPath(file_path, config);
      // Plan mode (CC `isPlanFile` parity): the only writable target is the
      // plan file. Anything else is blocked so plan mode stays read-only.
      const planMode = config?.configurable?.mode === 'plan';
      if (planMode && !resolved.startsWith(getPlansDirectory())) {
        return `[Blocked: plan mode allows writing only the plan file under ${getPlansDirectory()}]`;
      }
      const opts = {
        noGit,
        cwd: config?.configurable?.cwd as string | undefined,
        signal: config?.signal as AbortSignal | undefined,
        // The plan file lives under ~/.lucky/plan, outside every session
        // workspace, so the workspace-write fence would refuse it. The
        // plan-mode block above is the approval that widens this one call
        // (upstream stamps the same wider mode after its approval step).
        widerMode: planMode ? ('danger-full-access' as const) : undefined,
      };
      // Transparent pre-write snapshot (Hermes checkpoint parity) before the
      // file is overwritten — a failed snapshot never blocks the write.
      if (loadConfig().checkpoints?.enabled) {
        try {
          const { getCheckpointManager } = await import('@/services/checkpoints/checkpoint-manager.js');
          await getCheckpointManager().ensureCheckpoint(config?.configurable?.cwd ?? process.cwd(), 'before write');
        } catch {
          /* never block the write */
        }
      }
      const result = await writeFile(resolved, content, sid, opts);
      // Track for fast-resume (CC `extractReadFilesFromMessages` parity — Write
      // counts as access too, so the post-edit file content is re-attached).
      void import('@/services/session/read-state.js').then(({ recordAccess }) => recordAccess(sid, resolved));
      return (
        `[WRITE OK] ${file_path}\n` +
        `mode: overwrite\n` +
        `lines: ${result.oldTotalLines} → ${result.newTotalLines} | bytes: ${result.contentBytes}\n\n${ 
        result.diff}`
      );
    },
    {
      name: 'write',
      description: WRITE_DESCRIPTION,
      schema: writeSchema,
    }
  )
);
