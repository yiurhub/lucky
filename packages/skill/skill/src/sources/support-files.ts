/** Port of `_referenced_support_paths` (`skills_hub.py:155`).
 *
 *  Scans a SKILL.md body for local file references to the five allowlisted
 *  support directories (`references`, `templates`, `scripts`, `assets`,
 *  `examples`) and returns the set of relative paths found.  Any path
 *  traversal attempt (`../`) causes the function to return `null` (fail-closed).
 *  Used by the `github` and `url` adapters to discover which extra files to
 *  fetch alongside the SKILL.md. */

const ALLOWED_SUPPORT_DIRS = new Set(['references', 'templates', 'scripts', 'assets', 'examples']);

/** Matches local markdown links / backtick refs to one of the five
 *  allowlisted dirs.  Group 1 is the path starting with `dir/...`. */
const LOCAL_LINK_RE = /(?:\]\(|`|(?:^|[\s"']))((?:references|templates|scripts|assets|examples)\/[^\s)`"'<>]+)/gm;

/** Detects an `../` traversal inside any allowlisted dir prefix. */
const SUSPICIOUS_LOCAL_REF_RE = /(?:references|templates|scripts|assets|examples)\/(?:[^\s)`"'<>]*\/)?\.\.(?:\/|$)/;

/**
 * Extract support file paths from a SKILL.md body.
 *
 * @returns a set of relative paths (e.g. `references/foo.md`), or `null`
 *          if any reference looks like a path-traversal attempt (fail-closed).
 */
export function referencedSupportPaths(skillMd: string): Set<string> | null {
  const normalized = skillMd.replace(/\\/g, '/');

  // Fast reject: any `../` inside an allowlisted prefix → fail closed.
  if (SUSPICIOUS_LOCAL_REF_RE.test(normalized)) return null;

  const paths = new Set<string>();
  for (const match of normalized.matchAll(LOCAL_LINK_RE)) {
    const raw = decodeURIComponent((match[1] ?? '').split(/[)\s`"'<>]/)[0].replace(/[.,;:]+$/, ''));
    const safe = validateBundleRelPath(raw);
    if (!safe) return null; // invalid → fail closed
    const topDir = safe.split('/', 1)[0];
    if (ALLOWED_SUPPORT_DIRS.has(topDir)) paths.add(safe);
  }
  return paths;
}

/**
 * Validate a support-file relative path — reject `..`, absolute, and
 * Windows drive letters.
 * @returns the cleaned forward-slash path, or `null` if suspicious.
 */
function validateBundleRelPath(p: string): string | null {
  // eslint-disable-next-line no-control-regex -- rejecting control chars is the point
  if (!p || /[\x00-\x1f]/.test(p)) return null;
  // Reject Windows drive-letter roots (C:\…, C:/…)
  if (/^[A-Za-z]:/.test(p)) return null;
  // Normalise to forward slashes and split
  const segments = p.replace(/\\/g, '/').split('/').filter(Boolean);
  let depth = 0;
  for (const seg of segments) {
    if (seg === '..') {
      depth--;
      if (depth < 0) return null; // walks above root
    } else if (seg !== '.') {
      depth++;
    }
  }
  const cleaned = segments.join('/');
  // Reject if it resolves to a path outside the bundle root
  if (cleaned.startsWith('/') || cleaned.includes('/../') || cleaned.endsWith('/..')) return null;
  return cleaned;
}
