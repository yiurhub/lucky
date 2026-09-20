import io, os, re

def edit(path, pairs):
    raw = io.open(path, encoding='utf-8', newline='').read()
    nl = '\r\n' if '\r\n' in raw else '\n'
    s = raw.replace('\r\n', '\n')
    for old, new in pairs:
        if old not in s:
            print('MISS', path, '::', old.split('\n')[0][:70]); continue
        s = s.replace(old, new, 1)
    io.open(path, 'w', encoding='utf-8', newline='').write(s.replace('\n', nl))
    print('ok', path)

# 1 — one live2d module, not two.
edit('packages/client/runtime/src/apis/live2d.ts', [
  ("import type { ModelInfo } from '@lucky/contracts/types.js'\nimport { getApiBaseUrl } from './base'",
   "import type { Live2DModelResources, ModelInfo } from '@lucky/contracts/types.js'\nimport { getApiBaseUrl } from './base'\nimport { restGet } from './rest'"),
])
raw = io.open('packages/client/runtime/src/apis/live2d.ts', encoding='utf-8', newline='').read()
nl = '\r\n' if '\r\n' in raw else '\n'
s = raw.replace('\r\n', '\n')
s += '''
/** A model resolved to a loadable manifest URL plus its motion / expression /
 *  part vocabulary. `id` is a directory name or path under the model root —
 *  the persona's `live2d_model`, or an unsaved value from the editor. */
export async function live2dModel(
  id: string,
): Promise<{ url: string; resources: Live2DModelResources } | null> {
  const r = await restGet<{ url: string; resources: Live2DModelResources }>(
    `/api/v1/live2d/model?id=${encodeURIComponent(id)}`,
  )
  // The route answers with a path so the client decides its own origin — the
  // same document that serves it is the one the backend runs on.
  return r === null ? null : { url: `${await getApiBaseUrl()}${r.url}`, resources: r.resources }
}
'''
io.open('packages/client/runtime/src/apis/live2d.ts', 'w', encoding='utf-8', newline='').write(s.replace('\n', nl))
os.remove('packages/client/runtime/src/apis/models.ts')
print('ok live2d.ts, removed models.ts')

edit('packages/client/runtime/src/apis/index.ts', [
  ("export { listLive2dModels, getLive2dPrompt, setLive2dPrompt } from './live2d'",
   "export { listLive2dModels, live2dModel, getLive2dPrompt, setLive2dPrompt } from './live2d'"),
  ("export { live2dModel } from './models'\n", ""),
])

# 2 — one caller's helper, inlined.
edit('packages/client/runtime/src/apis/rest.ts', [
  ("  if (!res.ok) return { ok: false, status: res.status, error: await errorField(res) }",
   "  if (!res.ok) return { ok: false, status: res.status, error: (await errorBody(res)).error ?? `HTTP ${res.status}` }"),
])
raw = io.open('packages/client/runtime/src/apis/rest.ts', encoding='utf-8', newline='').read()
nl = '\r\n' if '\r\n' in raw else '\n'
s = raw.replace('\r\n', '\n')
s = re.sub(r"\nasync function errorField\(res: Response\): Promise<string> \{\n.*?\n\}\n", "\n", s, flags=re.S)
io.open('packages/client/runtime/src/apis/rest.ts', 'w', encoding='utf-8', newline='').write(s.replace('\n', nl))
print('ok rest.ts')

# 3 — module-private.
edit('packages/client/runtime/src/stores/client-settings.ts', [
  ("export function clientSettings(): ClientSettings {", "function clientSettings(): ClientSettings {"),
])

# 5 + 6 — module-private / no-op call.
edit('apps/desktop/src/web-document.ts', [
  ("export const APP_SCHEME = 'lucky-app'", "const APP_SCHEME = 'lucky-app'"),
])
edit('packages/live2d/live2d/src/models.ts', [
  ("  const root = join(LIVE2D_DIR, value)\n  const resolved = join(root, '.')\n  return resolved.startsWith(LIVE2D_DIR) ? resolved : null",
   "  const root = join(LIVE2D_DIR, value)\n  // `join` already collapses `..`, so containment is a plain prefix test.\n  return root.startsWith(LIVE2D_DIR) ? root : null"),
])

# 7 — the provider shapes already exist in @lucky/settings.
edit('packages/client/runtime/src/apis/providers.ts', [
  ("""import type { ProviderMeta, UsageScript } from '@lucky/settings'""",
   """import type { Model, Provider as ProviderConfig, UsageScript } from '@lucky/settings'"""),
])
raw = io.open('packages/client/runtime/src/apis/providers.ts', encoding='utf-8', newline='').read()
nl = '\r\n' if '\r\n' in raw else '\n'
s = raw.replace('\r\n', '\n')
start = s.index('/** One provider model row')
end = s.index('/** The provider write body')
s = s[:start] + '''/** One model row — the stored shape, which is what the route returns. */
export type ProviderModel = Model

/** One provider row as the route returns it: the stored config under its id,
 *  tagged with where it came from. */
export interface Provider extends ProviderConfig {
  id: string
  source: 'seed' | 'local' | 'default'
}

''' + s[end:]
io.open('packages/client/runtime/src/apis/providers.ts', 'w', encoding='utf-8', newline='').write(s.replace('\n', nl))
print('ok providers.ts')
