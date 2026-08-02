/** CC `utils/collapseReadSearch.ts` `getSearchReadSummaryText` port — the
 *  collapsed read/search group label + hint for a run of consecutive
 *  read/grep/glob tool-call parts. Present tense ("Reading 3 files…") while
 *  any part is still streaming (no `result`), past tense + dim when done.
 *  `read` counts UNIQUE file paths (a file read twice is one file — CC
 *  `readFilePaths.size`); grep/glob count operations. The hint is the latest
 *  part's primary arg (path for reads, quoted pattern for searches). */

export interface ReadSearchRunInfo {
  title: string;
  hint?: string;
  active: boolean;
}

interface ReadSearchPart {
  toolName?: string;
  args?: unknown;
  result?: unknown;
}

export function readSearchRunInfo(run: ReadSearchPart[]): ReadSearchRunInfo {
  const argsOf = (p: ReadSearchPart): Record<string, unknown> =>
    p?.args && typeof p.args === "object" ? (p.args as Record<string, unknown>) : {};
  const readParts = run.filter((p) => p?.toolName === "read");
  const searchParts = run.filter((p) => p?.toolName !== "read");
  const uniquePaths = new Set<string>();
  for (const p of readParts) {
    const a = argsOf(p);
    const path = a.file_path ?? a.path ?? a.file;
    if (typeof path === "string" && path) uniquePaths.add(path);
  }
  const active = run.some((p) => p?.result === undefined);
  // CC: reads count unique paths (fall back to operation count for
  // path-less bash reads); searches count operations.
  const readCount = uniquePaths.size > 0 ? uniquePaths.size : readParts.length;
  const searchCount = searchParts.length;

  const parts: string[] = [];
  if (searchCount > 0) {
    const verb = active ? (parts.length === 0 ? "Searching for" : "searching for") : (parts.length === 0 ? "Searched for" : "searched for");
    parts.push(`${verb} ${searchCount} ${searchCount === 1 ? "pattern" : "patterns"}`);
  }
  if (readCount > 0) {
    const verb = active ? (parts.length === 0 ? "Reading" : "reading") : (parts.length === 0 ? "Read" : "read");
    parts.push(`${verb} ${readCount} ${readCount === 1 ? "file" : "files"}`);
  }
  const title = parts.length > 0
    ? parts.join(", ") + (active ? "…" : "")
    : (active ? "Reading files…" : "Read files");

  // Hint: the LATEST part's primary arg (CC `latestDisplayHint`).
  let hint: string | undefined;
  for (const p of run) {
    const a = argsOf(p);
    if (p?.toolName === "read") {
      const path = a.file_path ?? a.path ?? a.file;
      if (typeof path === "string" && path) hint = path;
    } else {
      const pattern = a.pattern ?? a.glob;
      if (typeof pattern === "string" && pattern) hint = a.path ? `${a.path}: ${pattern}` : `"${pattern}"`;
    }
  }
  return { title, hint, active };
}
