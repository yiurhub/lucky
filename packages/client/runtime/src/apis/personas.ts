// Personas API — the character catalog and CRUD over /api/v1/personas, plus
// the avatar the panels render as an image.
import type { Persona } from '@lucky/contracts/types.js'
import { getBackendUrl, windowSessionId } from './base'
import { exportConfig } from './config'
import { restGet, restWrite } from './rest'

export async function listPersonas(): Promise<Persona[]> {
  const r = await restGet<{ personas: (Persona & { hasAvatar?: boolean })[] }>('/api/v1/personas')
  const base = await getBackendUrl()
  // `avatar` is the route URL, not a data URL: the panels use it directly as an
  // <img src>, and a persona without one keeps its own placeholder.
  return (r?.personas ?? []).map(p =>
    p.hasAvatar ? { ...p, avatar: `${base}/api/v1/personas/${encodeURIComponent(p.id)}/avatar` } : p,
  )
}

/** The persona bound to this window's session. Null while the backend has not
 *  created the session yet (startup race) or the file is missing — callers
 *  re-pull rather than falling back to a default nothing would correct. */
export async function currentPersona(prefetched?: Persona[]): Promise<Persona | null> {
  const sid = await windowSessionId()
  // The binding lives in config.json, so read it from the config export the
  // backend already serves: file-backed and answerable as soon as the HTTP
  // listener binds, unlike the session record (which folds the dsh log and
  // 404s until that host has booted).
  const cfg = await exportConfig().catch(() => null)
  if (cfg?.ok) {
    const personas = (cfg.data as { personas?: Record<string, string> } | null)?.personas
    const boundId = personas?.[sid]
    if (boundId) {
      const list = prefetched ?? await listPersonas()
      return list.find(p => p.id === boundId) ?? null
    }
  }
  let session = await restGet<{ persona?: string; boundPersona?: string }>(
    `/api/v1/sessions/${encodeURIComponent(sid)}`,
  ).catch(() => null)
  // A window that opened after the active-session event missed the client
  // update; the backend's active flag is the authority every window follows.
  if (session === null) {
    const active = await restGet<{ id?: string | null }>('/api/v1/sessions/active').catch(() => null)
    if (active?.id && active.id !== sid) {
      session = await restGet<{ persona?: string; boundPersona?: string }>(
        `/api/v1/sessions/${encodeURIComponent(active.id)}`,
      ).catch(() => null)
    }
  }
  const pid = session?.boundPersona ?? session?.persona
  if (!pid) return null
  const all = prefetched ?? await listPersonas()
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
