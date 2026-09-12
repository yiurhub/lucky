// Backend config defaults the console edits — the values the backend reads
// when it creates a session (`~/.lucky/config.json`'s `defaults`).
import { getApiBaseUrl } from './base';

/** Default working directory for conversations that name none of their own.
 *  Empty when unset — the backend then falls back to its own process cwd. */
export async function getDefaultCwd(): Promise<string> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/config/cwd`);
  if (!res.ok) throw new Error(`default cwd ${res.status}`);
  const body = (await res.json()) as { cwd?: string };
  return body.cwd ?? '';
}

/** Persist the default working directory; an empty string clears it. Throws
 *  the backend's message when the path is not an existing directory. */
export async function setDefaultCwd(cwd: string): Promise<string> {
  const base = await getApiBaseUrl();
  const res = await fetch(`${base}/api/v1/config/cwd`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cwd }),
  });
  const body = (await res.json().catch(() => ({}))) as { cwd?: string; error?: string };
  if (!res.ok) throw new Error(body.error ?? `default cwd ${res.status}`);
  return body.cwd ?? '';
}
