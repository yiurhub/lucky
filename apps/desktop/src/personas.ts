/** Persona fetches — go through the backend HTTP API. The backend
 *  (lucky/src/api/routes/persona.ts, sessions.ts) owns persona.json;
 *  no file I/O here. Currently no caller (index.ts uses backendGet
 *  directly); kept as the canonical HTTP shape so the renderer
 *  doesn't fork its own fetcher if a future caller needs it. */

import type { Persona } from '@lucky/contracts/types.js'

let _baseUrl: () => Promise<string> = () => Promise.resolve('')
export function bindBaseUrl(fn: () => Promise<string>): void {
  _baseUrl = fn
}

async function get<T>(path: string): Promise<T> {
  const base = await _baseUrl()
  const res = await fetch(`${base}${path}`)
  if (!res.ok) throw new Error(`HTTP ${res.status} on GET ${path}`)
  return res.json() as Promise<T>
}

export async function list(): Promise<Persona[]> {
  const r = await get<{ personas?: Persona[] }>('/api/v1/personas')
  return r.personas ?? []
}

export async function current(sessionId: string): Promise<Persona> {
  const r = await get<{ persona: Persona }>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/persona`)
  return r.persona
}
