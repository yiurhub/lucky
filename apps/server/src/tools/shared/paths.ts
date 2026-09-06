import { resolve } from 'path';
import fs from 'fs';

/** Resolve a tool path against the agent's pinned cwd (`configurable.cwd`) when
 *  it is relative; absolute paths are returned untouched. Absent cwd (normal
 *  turns) returns the path as-is so filesystem.readFile/writeFile keep resolving
 *  against `process.cwd()` exactly as before. Lets an isolated/worktree sub-agent
 *  address files by the same relative paths the parent would. */
export function resolveToolPath(p: string, config?: any): string {
  const base = config?.configurable?.cwd as string | undefined;
  return base ? resolve(base, p) : p;
}

/** Async fs.access wrapper returning a boolean. Used by the search tools to
 *  bail before spawning ripgrep against a missing path. */
export async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.promises.access(p);
    return true;
  } catch {
    return false;
  }
}
