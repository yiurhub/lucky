// Personas API — the character catalog and CRUD over the provider RPC surface,
// plus the avatar the panels render as an image.
import type { BackendEnvelope, Persona } from '@lucky/contracts/types.js'
import { getBackendUrl, windowSessionId } from '@lucky/client-runtime/apis/base.js'
import { exportConfig } from '@lucky/client-runtime/apis/config.js'
import { getActiveSessionId, getSession } from '@lucky/client-runtime/apis/sessions.js'
import { invokeEnvelope, invokeOrNull } from '@lucky/client-runtime/remote/index.js'

type PersonaSummary = Persona & { hasAvatar?: boolean; avatarVersion?: number }

function avatarUrl(base: string, id: string, version?: number): string {
  const query = version === undefined ? '' : `?v=${version}`
  return `${base}/media/personas/${encodeURIComponent(id)}/avatar${query}`
}

async function withAvatarUrl(persona: PersonaSummary): Promise<Persona> {
  if (!persona.avatar) return persona
  const { hasAvatar: _hasAvatar, avatarVersion, ...rest } = persona
  return { ...rest, avatar: avatarUrl(await getBackendUrl(), persona.id, avatarVersion) }
}

async function normalizePersonaResponse(
  r: BackendEnvelope<{ ok: true; id: string; persona: Persona }>,
): Promise<BackendEnvelope<{ ok: true; id: string; persona: Persona }>> {
  if (!r.ok) return r
  return { ok: true, data: { ...r.data, persona: await withAvatarUrl(r.data.persona) } }
}

export async function listPersonas(): Promise<Persona[]> {
  const r = await invokeOrNull<{ personas: PersonaSummary[] }>('personas.list')
  const base = await getBackendUrl()
  // `avatar` is the route URL, not a data URL: the panels use it directly as an
  // <img src>, and a persona without one keeps its own placeholder. The
  // version query changes with the stored file so a fresh avatar reloads at
  // once and the immutable response stays cached for every later paint.
  return (r?.personas ?? []).map((p) => {
    const { hasAvatar, avatarVersion, ...rest } = p
    const url = hasAvatar ? avatarUrl(base, p.id, avatarVersion) : undefined
    return { ...rest, avatar: url }
  })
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
  let session = await getSession(sid)
  // A window that opened after the active-session event missed the client
  // update; the backend's active flag is the authority every window follows.
  if (session === null) {
    const activeId = await getActiveSessionId()
    if (activeId && activeId !== sid) session = await getSession(activeId)
  }
  const pid = session?.boundPersona ?? session?.persona
  if (!pid) return null
  const all = prefetched ?? await listPersonas()
  return all.find(p => p.id === pid) ?? null
}

export async function createPersona(body: Partial<Persona>) {
  return normalizePersonaResponse(
    await invokeEnvelope<{ ok: true; id: string; persona: Persona }>('personas.create', { ...body }),
  )
}

export async function updatePersona(id: string, body: Partial<Persona>) {
  return normalizePersonaResponse(
    await invokeEnvelope<{ ok: true; id: string; persona: Persona }>('personas.update', { ...body, id }),
  )
}

/** Persist the persona's avatar image (a PNG data URL from the editor's head
 *  preview). */
export async function setPersonaAvatar(id: string, dataUrl: string) {
  return normalizePersonaResponse(
    await invokeEnvelope<{ ok: true; id: string; persona: Persona }>('personas.setAvatar', { id, dataUrl }),
  )
}

export function removePersona(id: string) {
  return invokeEnvelope<{ ok: boolean }>('personas.deletePersona', { id })
}
