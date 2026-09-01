/** Re-export center for the filesystem module. External callers continue to
 *  import `@/services/filesystem.js` and get the same surface (minus
 *  `initFilesystem`, which was removed in favour of lazy on-demand
 *  snapshot creation — the first write creates the per-session tree). */
export { MAX_OUTPUT_SIZE, DEFAULT_MAX_OUTPUT_TOKENS, resolveMaxTokens } from './limits.js';
export type { ReadOptions, ReadLinesResult, WriteOptions, WriteResult } from './limits.js';
export { removeSessionFileHistory } from './snapshot.js';
export {
  makeSnapshot,
  trackEdit,
  list,
  rewind,
  getDiffStats,
  hasAnyChanges,
  canRestore,
  isEnabled,
} from './message-history.js';
export type { MessageSnapshot, FileHistoryState, FileHistorySnapshot } from './message-history.js';
export { readFile, writeFile, exists, getFileSize, listFiles, findFiles, fileHistory, diff, rollback } from './io.js';
export { buildGitDiff, countLines } from './io.js';
