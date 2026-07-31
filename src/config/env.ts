/** `~/.lucky/.env` loader — port of hermes `load_env` (config.py:7266).
 *  Secrets live out of `config.json`; `${VAR}` references in config values
 *  expand against `process.env`, which this populates at bootstrap. Shell env
 *  wins (an existing `process.env` value is never overridden). */
import { readFileSync, statSync, existsSync } from "fs";
import { join } from "path";
import { getLuckyDir } from "./defaults.js";

export function getEnvPath(): string { return join(getLuckyDir(), ".env"); }

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** UTF-8 BOM (U+FEFF) first-code-unit check — kept as a number to avoid an
 *  invisible byte in the source. */
const UTF8_BOM = 0xFEFF;

/** `.env` value grammar (config.py:7243). Double quotes unescape `\"`→`"` and
 *  `\\`→`\` (unknown escapes are left literal); single quotes are literal;
 *  otherwise the trimmed value is taken as-is. */
export function parseEnvValue(raw: string): string {
  const v = raw.trim();
  if (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') {
    return v.slice(1, -1).replace(
      /\\(.)/g,
      (_m, c: string) => (c === '"' ? '"' : c === "\\" ? "\\" : "\\" + c),
    );
  }
  if (v.length >= 2 && v[0] === "'" && v[v.length - 1] === "'") return v.slice(1, -1);
  return v;
}

let envCache: { key: string; vars: Record<string, string> } | null = null;

/** Read `~/.lucky/.env` into a dict, cached by (path, mtime, size) (config.py:7266).
 *  BOM-tolerant; a leading `export ` prefix and `#` comment lines are skipped. */
export function loadEnv(): Record<string, string> {
  const path = getEnvPath();
  let key: string;
  try {
    const st = statSync(path);
    key = `${path}:${st.mtimeMs}:${st.size}`;
  } catch {
    key = `${path}:-:-`;
  }
  if (envCache && envCache.key === key) return { ...envCache.vars };

  const vars: Record<string, string> = {};
  if (existsSync(path)) {
    try {
      const raw = readFileSync(path, "utf-8");
      const text = raw.charCodeAt(0) === UTF8_BOM ? raw.slice(1) : raw;
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const l = trimmed.replace(/^export\s+/, "");
        const eq = l.indexOf("=");
        if (eq < 0) continue;
        const name = l.slice(0, eq).trim();
        if (!ENV_NAME_RE.test(name)) continue;
        vars[name] = parseEnvValue(l.slice(eq + 1));
      }
    } catch {}
  }
  envCache = { key, vars };
  return { ...vars };
}

/** Drop the in-memory `.env` cache. Writers (none in-tree today) should call
 *  this so the next `loadEnv` rebuilds even on filesystems with coarse mtime. */
export function invalidateEnvCache(): void { envCache = null; }

/** Populate `process.env` from `~/.lucky/.env` without overriding existing
 *  shell values. Idempotent + mtime-cached; call once at bootstrap before
 *  `loadConfig` so `${VAR}` references expand. */
export function loadDotenv(): void {
  for (const [k, v] of Object.entries(loadEnv())) {
    if (!(k in process.env)) process.env[k] = v;
  }
}
