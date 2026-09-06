/**
 * Unified-diff parsing — minimal local implementation.
 * Ported from upstream without external dependencies.
 */

export interface FileChangeInfo {
  /** File name */
  file_name: string;
  /** Full path */
  fullPath: string;
  /** Number of insertions */
  insertions: number;
  /** Number of deletions */
  deletions: number;
  /** Raw diff content */
  diff: string;
}

/** Parse file path from diff content. Supports `Index:`, `+++ b/` (git) and
  `--- a/` formats. */
function parseFilePathFromDiff(diffContent: string): string | null {
  const lines = diffContent.split('\n');
  for (const line of lines) {
    if (line.startsWith('Index: ')) return line.substring(7).trim();
  }
  for (const line of lines) {
    if (line.startsWith('+++ b/')) return line.substring(6).trim();
  }
  for (const line of lines) {
    if (line.startsWith('--- a/')) return line.substring(6).trim();
  }
  return null;
}

/** Parse a unified diff string into file info + change statistics. */
export const parseDiff = (diff: string, file_nameHint?: string): FileChangeInfo => {
  const lines = diff.split('\n');
  const gitLine = lines.find((line) => line.startsWith('diff --git'));
  let file_name = file_nameHint || 'Unknown file';
  let fullPath = file_nameHint || 'Unknown file';
  if (gitLine) {
    const match = gitLine.match(/diff --git a\/(.+) b\/(.+)/);
    if (match) {
      fullPath = match[1];
      file_name = fullPath.split('/').pop() || fullPath;
    }
  } else {
    const parsedPath = parseFilePathFromDiff(diff);
    if (parsedPath) {
      fullPath = parsedPath;
      file_name = parsedPath.split(/[\\/]/).pop() || parsedPath;
    } else if (file_nameHint) {
      file_name = file_nameHint.split(/[\\/]/).pop() || file_nameHint;
      fullPath = file_nameHint;
    }
  }
  let insertions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (
      line.startsWith('diff --git') ||
      line.startsWith('index ') ||
      line.startsWith('---') ||
      line.startsWith('+++') ||
      line.startsWith('@@') ||
      line.startsWith('\\')
    ) {
      continue;
    }
    if (line.startsWith('+')) insertions++;
    else if (line.startsWith('-')) deletions++;
  }
  return { file_name, fullPath, insertions, deletions, diff };
};
