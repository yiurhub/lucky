// Personas API — the character catalog and CRUD over /api/v1/personas, plus
// the avatar the panels render as an image.
import type { Persona } from '@lucky/contracts/types.js'
import { getApiBaseUrl, getSessionId } from './base'
import { restGet, restWrite } from './rest'

/** The session this window follows: its own `?agent=` when it has one (a
 *  per-agent pet window), otherwise the backend's active session. */
async function windowSessionId(): Promise<string> {
  const agent = new URLSearchParams(location.search).get('agent')
  return agent && agent !== 'main' ? agent : getSessionId()
}

export async function listPersonas(): Promise<Persona[]> {
  const r = await restGet<{ personas: (Persona & { hasAvatar?: boolean })[] }>('/api/v1/personas')
  const base = await getApiBaseUrl()
  // `avatar` is the route URL, not a data URL: the panels use it directly as an
  // <img src>, and a persona without one keeps its own placeholder.
  return (r?.personas ?? []).map(p =>
    p.hasAvatar ? { ...p, avatar: `${base}/api/v1/personas/${encodeURIComponent(p.id)}/avatar` } : p,
  )
}

/** The persona bound to this window's session. Null while the backend has not
 *  created the session yet (startup race) or the file is missing — callers
 *  re-pull rather than falling back to a default nothing would correct. */
export async function currentPersona(): Promise<Persona | null> {
  const sid = await windowSessionId()
  const session = await restGet<{ persona?: string; boundPersona?: string }>(
    `/api/v1/sessions/${encodeURIComponent(sid)}`,
  )
  const pid = session?.boundPersona ?? session?.persona
  if (!pid) return null
  const all = await listPersonas()
  return all.find(p => p.id === pid) ?? null
}

export function createPersona(body: Partial<Persona>) {
  return restWrite<{ ok: true; id: string; persona: Persona }>('POST', '/api/v1/personas', body)
}

export function updatePersona(id: string, body: Partial<Persona>) {
  return restWrite<{ ok: true; id: string; persona: Persona }>('PUT', `/api/v1/personas/${encodeURIComponent(id)}`, body)
}

/** Persist the persona's avatar image (a PNG data URL from the editor's head
 *  preview). */
export function setPersonaAvatar(id: string, dataUrl: string) {
  return restWrite<{ ok: true; id: string; persona: Persona }>(
    'PUT',
    `/api/v1/personas/${encodeURIComponent(id)}/avatar`,
    { dataUrl },
  )
}

export function removePersona(id: string) {
  return restWrite<{ ok: boolean }>('DELETE', `/api/v1/personas/${encodeURIComponent(id)}`)
}
