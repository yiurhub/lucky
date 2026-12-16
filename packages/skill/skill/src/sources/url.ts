/** Direct SKILL.md URL adapter .
 *  `search` returns [] (URLs can't be searched). `fetch` GETs an HTTP(S) URL
 *  ending in `.md`, parses it, then fetches any referenced support files
 *  (references/templates/scripts/assets/examples) from the same netloc only. */
import type { SkillSourceAdapter } from './types.js'
import { referencedSupportPaths } from './support-files.js'

const TIMEOUT_MS = 30_000
const MAX_REDIRECTS = 5

async function guardedFetch(url: string, maxRedirects = MAX_REDIRECTS): Promise<Response> {
  let current = url
  for (let i = 0; i <= maxRedirects; i++) {
    const c = new AbortController()
    const t = setTimeout(() => { c.abort() }, TIMEOUT_MS)
    try {
      const res = await fetch(current, { signal: c.signal, redirect: 'manual' })
      clearTimeout(t)
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location')
        if (!loc) throw new Error('redirect with no Location header')
        void res.body?.cancel().catch(() => undefined)
        // Resolve relative redirect against current URL
        current = new URL(loc, current).href
        continue
      }
      return res
    } catch (e) {
      clearTimeout(t)
      throw e
    }
  }
  throw new Error(`too many redirects (max ${MAX_REDIRECTS})`)
}

export const urlAdapter: SkillSourceAdapter = {
  search() {
    return Promise.resolve<never[]>([])
  },

  async fetch(id) {
    // id IS the URL
    const url = id
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Error(`invalid URL "${url}"`)
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`unsupported protocol: ${parsed.protocol}`)
    }

    const res = await guardedFetch(url)
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`)
    const skillMd = await res.text()

    const files: Array<{ path: string; contents: string }> = [{ path: 'SKILL.md', contents: skillMd }]

    // Discover referenced support files — fetch only from the same netloc
    const refs = referencedSupportPaths(skillMd)
    if (refs) {
      const baseDir = parsed.pathname.replace(/\/[^/]*$/, '/')
      for (const relPath of refs) {
        const fileUrl = `${parsed.protocol}//${parsed.host}${baseDir}${relPath}`
        // Verify same netloc (redundant but safe)
        const fp = new URL(fileUrl)
        if (fp.host !== parsed.host) continue
        try {
          const fr = await guardedFetch(fileUrl)
          if (fr.ok) files.push({ path: relPath, contents: await fr.text() })
        } catch {
          /* skip missing optional files */
        }
      }
    }

    return { files, source: parsed.host }
  },
}
