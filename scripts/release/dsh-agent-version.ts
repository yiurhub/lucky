/**
 * Lucky's default dsh agent version: the `@deepseek-ai/dsh` catalog entry in
 * `pnpm-workspace.yaml` is the one declaration. Every `@deepseek-ai/dsh*`
 * catalog entry, every literal dependency pin in a workspace manifest, and
 * every plugin dsh peer pin mirrors it.
 *
 * Reading uses no installed dependency (the check runs before an install), so
 * the flat `catalog:` mapping is parsed from the workspace file's lines.
 */

import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** The catalog entry that declares lucky's default dsh agent version. */
export const DSH_AGENT_PACKAGE = '@deepseek-ai/dsh'

/** Prefix of the dsh packages that follow the default agent version. */
const DSH_PACKAGE_PREFIX = '@deepseek-ai/dsh-'

/** Workspace file holding the catalog declaration. */
const WORKSPACE_MANIFEST = 'pnpm-workspace.yaml'

/** Application manifest that carries the CLI's dsh line plugins peer against. */
const CLI_MANIFEST = 'apps/cli/package.json'

/** Manifest patterns covering every pnpm workspace member including the root. */
const WORKSPACE_PATTERNS = [
  'package.json',
  'packages/*/package.json',
  'packages/*/*/package.json',
  'apps/*/package.json',
  'plugins/*/package.json',
] as const

/** Dependency sections a manifest pin can live in. */
const DEPENDENCY_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const

/** Versions acceptable as the exact default agent line. */
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/** A line of the workspace `catalog:` mapping. */
interface CatalogEntry {
  readonly key: string
  readonly value: string
  readonly quote: "'" | '"' | ''
  readonly lineIndex: number
}

/** Whether a dependency name belongs to the dsh packages. */
export function isDshPackage(name: string): boolean {
  return name === DSH_AGENT_PACKAGE || name.startsWith(DSH_PACKAGE_PREFIX)
}

/** Whether a parsed manifest value is a plain object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Describe an error for a reader.
 * @param error - Caught value.
 * @returns Its message.
 */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Read and parse a `package.json` manifest.
 * @param path - absolute manifest path.
 * @returns The parsed object.
 */
function readManifestFile(path: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Error(`cannot read ${path}: ${messageOf(error)}`)
  }
  if (!isRecord(parsed)) throw new Error(`${path} is not a JSON object`)
  return parsed
}

/**
 * Read the workspace file.
 * @param root - repository root.
 * @returns The file text.
 */
function readWorkspaceText(root: string): string {
  const path = join(root, WORKSPACE_MANIFEST)
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    throw new Error(`cannot read ${WORKSPACE_MANIFEST}: ${messageOf(error)}`)
  }
}

/**
 * Split a catalog value into its unquoted text and its quoting style.
 * @param raw - raw value after the colon.
 * @returns The value and the quote character used, if any.
 */
function parseCatalogValue(raw: string): { value: string; quote: "'" | '"' | '' } {
  const trimmed = raw.trim()
  const first = trimmed[0]
  if ((first === "'" || first === '"') && trimmed.endsWith(first) && trimmed.length >= 2) {
    return { value: trimmed.slice(1, -1), quote: first }
  }
  return { value: trimmed, quote: '' }
}

/**
 * Parse one flat `catalog:` mapping line.
 * @param line - file line.
 * @param lineIndex - zero-based line index.
 * @returns The entry, or undefined when the line is not a mapping line.
 */
function parseCatalogLine(line: string, lineIndex: number): CatalogEntry | undefined {
  const match = /^\s+('(?:[^']+)'|"(?:[^"]+)"|[^:#\s][^:#]*?):\s*(.*?)\s*$/.exec(line)
  if (match === null) return undefined
  const [, rawKey, rawValue] = match
  const key = rawKey.startsWith("'") || rawKey.startsWith('"') ? rawKey.slice(1, -1) : rawKey
  const { value, quote } = parseCatalogValue(rawValue)
  return { key, value, quote, lineIndex }
}

/**
 * Read the workspace `catalog:` entries.
 * @param text - `pnpm-workspace.yaml` contents.
 * @returns Entries in file order.
 */
function readCatalogEntries(text: string): CatalogEntry[] {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex(line => /^catalog:\s*(?:#.*)?$/.test(line))
  if (start === -1) return []
  const entries: CatalogEntry[] = []
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines.at(index) ?? ''
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue
    if (!/^\s/.test(line)) break
    const entry = parseCatalogLine(line, index)
    if (entry !== undefined) entries.push(entry)
  }
  return entries
}

/**
 * Read the default dsh agent version from the workspace catalog.
 * @param root - repository root.
 * @returns The exact `@deepseek-ai/dsh` catalog version.
 */
export function readDshAgentVersion(root: string): string {
  const entries = readCatalogEntries(readWorkspaceText(root))
  const source = entries.find(entry => entry.key === DSH_AGENT_PACKAGE)
  if (source === undefined) throw new Error(`${WORKSPACE_MANIFEST} catalog must declare ${DSH_AGENT_PACKAGE}`)
  if (!VERSION_PATTERN.test(source.value)) {
    throw new Error(`${WORKSPACE_MANIFEST} catalog ${DSH_AGENT_PACKAGE} must be an exact version, got ${source.value}`)
  }
  return source.value
}

/**
 * List every workspace manifest, root included, sorted by path.
 * @param root - repository root.
 * @returns Repository-relative manifest paths.
 */
function workspaceManifests(root: string): string[] {
  return globSync([...WORKSPACE_PATTERNS], { cwd: root }).map(path => path.replaceAll('\\', '/')).sort()
}

/** Whether the default dsh agent version is synchronized across the workspace. */
export interface DshAgentOutcome {
  readonly ok: boolean
  readonly lines: string[]
}

/**
 * Check that every `@deepseek-ai/dsh*` catalog entry, literal manifest pin and
 * plugin dsh peer matches the catalog's default dsh agent version.
 * @param root - repository root.
 * @returns Whether the workspace is synchronized, with the lines describing it.
 */
export function checkDshAgentVersion(root: string): DshAgentOutcome {
  const entries = readCatalogEntries(readWorkspaceText(root))
  const source = entries.find(entry => entry.key === DSH_AGENT_PACKAGE)
  if (source === undefined) return { ok: false, lines: [`${WORKSPACE_MANIFEST} catalog must declare ${DSH_AGENT_PACKAGE}`] }
  const version = source.value
  if (!VERSION_PATTERN.test(version)) {
    return { ok: false, lines: [`${WORKSPACE_MANIFEST} catalog ${DSH_AGENT_PACKAGE} must be an exact version, got ${version}`] }
  }

  const problems: string[] = []
  const catalogDsh = entries.filter(entry => isDshPackage(entry.key))
  for (const entry of catalogDsh) {
    if (entry.value !== version) problems.push(`${WORKSPACE_MANIFEST} catalog.${entry.key}: ${entry.value} (expected ${version})`)
  }
  const catalogKeys = new Set(entries.map(entry => entry.key))

  let cliLine: string | undefined
  let cliManifest: Record<string, unknown> | undefined
  try {
    cliManifest = readManifestFile(join(root, CLI_MANIFEST))
  } catch (error) {
    problems.push(`${CLI_MANIFEST}: ${messageOf(error)}`)
  }
  if (cliManifest !== undefined) {
    const dependencies = cliManifest.dependencies
    const spec = isRecord(dependencies) ? dependencies[DSH_AGENT_PACKAGE] : undefined
    if (typeof spec !== 'string') {
      problems.push(`${CLI_MANIFEST} must declare "${DSH_AGENT_PACKAGE}" in dependencies`)
    } else if (spec.startsWith('catalog:')) {
      cliLine = entries.find(entry => entry.key === DSH_AGENT_PACKAGE)?.value
    } else {
      cliLine = spec
    }
    if (cliLine !== undefined && cliLine !== version) {
      problems.push(`${CLI_MANIFEST} dependencies.${DSH_AGENT_PACKAGE}: ${cliLine} (expected ${version})`)
    }
  }

  let pinCount = 0
  for (const manifestPath of workspaceManifests(root)) {
    const manifest = readManifestFile(join(root, manifestPath))
    for (const section of DEPENDENCY_SECTIONS) {
      const dependencies = manifest[section]
      if (!isRecord(dependencies)) continue
      for (const [name, spec] of Object.entries(dependencies)) {
        if (!isDshPackage(name) || typeof spec !== 'string') continue
        if (spec.startsWith('catalog:')) {
          if (!catalogKeys.has(name)) {
            problems.push(`${manifestPath}: ${section}.${name} uses ${spec} but the catalog has no ${name}`)
          }
          continue
        }
        pinCount += 1
        if (spec !== version) problems.push(`${manifestPath}: ${section}.${name}: ${spec} (expected ${version})`)
        if (manifestPath.startsWith('plugins/') && section === 'peerDependencies' && cliLine !== undefined && spec !== cliLine) {
          problems.push(`${manifestPath}: ${section}.${name}: ${spec} (expected CLI ${DSH_AGENT_PACKAGE} line ${cliLine})`)
        }
      }
    }
  }

  if (problems.length > 0) {
    return { ok: false, lines: [`dsh agent version ${version} is out of sync (${String(problems.length)} problem(s)):`, ...problems.map(problem => `  ${problem}`)] }
  }
  return {
    ok: true,
    lines: [`dsh agent ${version}: ${String(catalogDsh.length)} catalog entries and ${String(pinCount)} manifest pin(s) match`],
  }
}

/** One file the dsh agent version bump rewrites, with its complete new contents. */
export interface DshAgentBumpFile {
  readonly path: string
  readonly content: string
}

/** The planned rewrite of the default dsh agent version line and its mirrors. */
export interface DshAgentBumpPlan {
  readonly from: string
  readonly to: string
  readonly catalogEntries: number
  readonly manifestPins: number
  readonly minAgeEntries: number
  readonly files: readonly DshAgentBumpFile[]
}

/**
 * Replace a catalog line's value while preserving its key quoting and comment.
 * @param line - original line.
 * @param value - new value.
 * @param quote - quoting style the line used.
 * @returns The rewritten line.
 */
function replaceCatalogValue(line: string, value: string, quote: "'" | '"' | ''): string {
  const match = /^(\s*(?:'[^']*'|"[^"]*"|[^:#]+?):\s*)(?:'[^']*'|"[^"]*"|[^\s#]+)(.*)$/.exec(line)
  if (match === null) throw new Error(`cannot rewrite catalog line: ${line}`)
  const rendered = quote === "'" ? `'${value}'` : quote === '"' ? `"${value}"` : value
  return `${match[1]}${rendered}${match[2]}`
}

/**
 * Plan the rewrite of the default dsh agent version: the `@deepseek-ai/dsh*`
 * catalog entries, the literal pins in workspace manifests, and any
 * `minimumReleaseAgeExclude` entries naming the previous version.
 * @param root - repository root.
 * @param next - exact new dsh agent version.
 * @returns The files to rewrite and the change counts.
 */
export function planDshAgentBump(root: string, next: string): DshAgentBumpPlan {
  if (!VERSION_PATTERN.test(next)) {
    throw new Error(`usage: release:dsh-agent <x.y.z> [--dry-run], got ${next}`)
  }
  const baseline = checkDshAgentVersion(root)
  if (!baseline.ok) throw new Error(baseline.lines.join('\n'))
  const from = readDshAgentVersion(root)
  if (next === from) throw new Error(`dsh agent version is already ${from}`)

  const workspaceText = readWorkspaceText(root)
  const newline = workspaceText.includes('\r\n') ? '\r\n' : '\n'
  const lines = workspaceText.split(/\r?\n/)
  const entries = readCatalogEntries(workspaceText)
  let catalogEntries = 0
  for (const entry of entries) {
    if (!isDshPackage(entry.key)) continue
    const line = lines[entry.lineIndex] ?? ''
    lines[entry.lineIndex] = replaceCatalogValue(line, next, entry.quote)
    catalogEntries += 1
  }

  let minAgeEntries = 0
  const minAgeStart = lines.findIndex(line => /^minimumReleaseAgeExclude:\s*$/.test(line))
  if (minAgeStart !== -1) {
    for (let index = minAgeStart + 1; index < lines.length; index += 1) {
      const line = lines.at(index) ?? ''
      if (line.trim() === '' || line.trimStart().startsWith('#')) continue
      if (!/^\s/.test(line)) break
      const match = /^(\s*-\s*)(['"]?)(@deepseek-ai\/dsh[^@'"]*)@([^'"]+)\2(\s*)$/.exec(line)
      if (match === null) continue
      const [, lead, quote, name, version, tail] = match
      if (!isDshPackage(name) || version !== from) continue
      lines[index] = `${lead}${quote}${name}@${next}${quote}${tail}`
      minAgeEntries += 1
    }
  }

  const files: DshAgentBumpFile[] = [{ path: WORKSPACE_MANIFEST, content: lines.join(newline) }]
  let manifestPins = 0
  for (const manifestPath of workspaceManifests(root)) {
    const manifest = readManifestFile(join(root, manifestPath))
    let text = readFileSync(join(root, manifestPath), 'utf8')
    let changed = false
    for (const section of DEPENDENCY_SECTIONS) {
      const dependencies = manifest[section]
      if (!isRecord(dependencies)) continue
      for (const [name, spec] of Object.entries(dependencies)) {
        if (!isDshPackage(name) || typeof spec !== 'string' || spec.startsWith('catalog:')) continue
        if (spec !== from) continue
        const needle = `"${name}": "${spec}"`
        if (!text.includes(needle)) throw new Error(`${manifestPath}: cannot locate ${needle}`)
        text = text.replaceAll(needle, `"${name}": "${next}"`)
        manifestPins += 1
        changed = true
      }
    }
    if (changed) files.push({ path: manifestPath, content: text })
  }

  return { from, to: next, catalogEntries, manifestPins, minAgeEntries, files }
}
