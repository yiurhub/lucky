/** Approve pnpm's pending dependency build scripts in the lucky profile's
 *  workspace settings. Ported from dsh's plugin-manager build approval so the
 *  install flow records the scripts pnpm skipped non-interactively and the UI
 *  can ask for the same decision dsh asks for. */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { isAlias, isMap, isNode, isScalar, parseDocument, visit } from 'yaml'

/** Value pnpm leaves for a build script that still needs a decision. */
const UNDECIDED_BUILD = 'set this to true or false'

/** Where a non-interactive run names the build scripts it skipped. */
const IGNORED_BUILDS = /\bIgnored build scripts: (.+)/

/** The `allowBuilds` key pnpm suggests when it refuses to prepare a git-hosted package. */
const GIT_DEP_PREPARE = /ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED[\s\S]*?^allowBuilds:\r?\n[ \t]+(.+?): true$/m

/** A build-approval request that no longer matches the profile policy. */
export class BuildApprovalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BuildApprovalError'
  }
}

/** Whether an `allowBuilds` key names a git URL that carries a credential. */
function carriesCredential(key: string): boolean {
  const at = key.indexOf('@git+')
  if (at === -1) return false
  const url = URL.parse(key.slice(at + '@git+'.length).replace(/#.*$/s, ''))
  return url !== null && (url.password !== '' || (url.username !== '' && /^https?:$/.test(url.protocol)))
}

async function readPolicy(dir: string) {
  let text: string
  try {
    text = await readFile(join(dir, 'pnpm-workspace.yaml'), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    text = '{}\n'
  }
  const document = parseDocument(text)
  if (document.errors.length > 0) throw document.errors[0]
  if (!isMap(document.contents)) throw new Error('pnpm-workspace.yaml must be a YAML mapping')
  const builds = document.get('allowBuilds')
  if (builds !== undefined && !isMap(builds)) throw new Error('allowBuilds must be a YAML mapping')
  visit(builds ?? null, (_key, node) => {
    if (isAlias(node) || (isNode(node) && 'anchor' in node && node.anchor)) {
      throw new Error('allowBuilds must not contain YAML anchors or aliases')
    }
  })
  const keys = isMap(builds) ? builds.items.flatMap(({ key }) =>
    isScalar(key) && typeof key.value === 'string' ? [key.value] : []) : []
  const pending = isMap(builds) ? builds.items.flatMap(({ key, value }) =>
    isScalar(key) && typeof key.value === 'string' && !/[*?]/.test(key.value)
      && isScalar(value) && value.value === UNDECIDED_BUILD ? [key.value] : []) : []
  return { document, pending, keys }
}

/** The exact build-script names a pnpm run reported as ignored or refused. */
export function blockedBuildNames(output: string): string[] {
  const ignored = IGNORED_BUILDS.exec(output)?.[1]?.split(',') ?? []
  const git = GIT_DEP_PREPARE.exec(output)?.[1]
  return [...ignored, ...git === undefined ? [] : [git]]
    .map(name => name.trim())
    .filter(name => name !== '' && !/[*?]/.test(name) && !carriesCredential(name))
}

/** Record the build scripts a run reported as blocked, then list every
 *  `allowBuilds` key awaiting a decision. */
export async function recordPendingBuilds(dir: string, output: string): Promise<string[]> {
  const { document, pending, keys } = await readPolicy(dir)
  const known = new Set(keys)
  const added = blockedBuildNames(output).filter(name => !known.has(name))
  if (added.length === 0) return pending
  for (const name of added) document.setIn(['allowBuilds', name], UNDECIDED_BUILD)
  await writeFileAtomic(join(dir, 'pnpm-workspace.yaml'), String(document), { mode: 0o600 })
  return [...pending, ...added]
}

/** Every `allowBuilds` key still waiting for a decision. */
export async function listPendingBuilds(dir: string): Promise<string[]> {
  return (await readPolicy(dir)).pending
}

/** Persist approval without running scripts; the caller runs the install. */
export async function approveBuilds(dir: string, names: readonly string[]): Promise<void> {
  const { document, pending } = await readPolicy(dir)
  if (names.some(name => !pending.includes(name))) throw new BuildApprovalError('stale build approval')
  if (names.length === 0) return
  for (const name of names) document.setIn(['allowBuilds', name], true)
  await writeFileAtomic(join(dir, 'pnpm-workspace.yaml'), String(document), { mode: 0o600 })
}
