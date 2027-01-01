/** Preset, model-list and icon source backed by the installed cc-switch app
 *  binary. Tauri embeds its frontend as plaintext `/assets/...` keys followed
 *  by Brotli data; this module reads the exe once per mtime, decompresses the
 *  JS chunks in memory and uses Acorn's standard JS parser to locate the preset
 *  arrays, icon maps and metadata. Nothing is copied into lucky; local app
 *  updates flow through on the next read. */
import { createHash } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { parse } from 'acorn'
import {
  wireApi,
  type ProviderFormConfig,
  type ProviderFormOption,
  type ProviderPresetItem,
} from '@lucky/providers/presets.js'
import type {
  ProviderIconItem,
  ProviderUsageConfig,
  UsageDetector,
  UsageScript,
  UsageTemplate,
} from '@lucky/registry'

export interface CcSwitchIcon {
  bytes: Buffer
  contentType: string
}

const ENV_MODEL_KEYS = [
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL',
] as const

const ASSET_RE = /\/assets\/[A-Za-z0-9_.-]+\.(?:js|css|svg|png|jpe?g|gif|webp|ico|woff2?|ttf|json)/g
const MAX_MODELS = 24
const FAIL_TTL_MS = 30_000

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  return s || undefined
}

// ── Acorn AST helpers (standard parser; no hand-rolled JS parser) ───────────

interface AstNode {
  type: string
  [key: string]: unknown
}

const isAstNode = (v: unknown): v is AstNode => isRecord(v) && typeof v.type === 'string'

function visitAst(value: unknown, visit: (node: AstNode) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) visitAst(item, visit)
    return
  }
  if (!isAstNode(value)) return
  visit(value)
  for (const [key, child] of Object.entries(value)) {
    if (key === 'start' || key === 'end' || key === 'loc' || key === 'range' || key === 'type') continue
    visitAst(child, visit)
  }
}

interface JsAsset {
  key: string
  text: string
}

interface ParsedChunk {
  key: string
  program: AstNode
}

/** The base translation bundle (`/assets/zh-<hash>.js`, not `zh-TW`). */
function isZhAsset(key: string): boolean {
  return /(?:^|\/)zh-(?!TW-)[^/]+\.js$/.test(key)
}

function parsePrograms(sources: readonly JsAsset[]): ParsedChunk[] {
  const programs: ParsedChunk[] = []
  for (const { key, text } of sources) {
    const presetChunk = text.includes('settingsConfig') && /\[\s*\{\s*name\s*:/.test(text)
    const iconChunk = text.includes('ai-provider')
      || (text.match(/<svg/g)?.length ?? 0) > 10
      || (text.includes('import.meta.url') && (text.match(/new URL\(/g)?.length ?? 0) > 5)
    const usageChunk = text.includes('codingPlanProvider')
      || text.includes('usageScript.template')
      || (text.includes('CUSTOM') && text.includes('TOKEN_PLAN') && text.includes('OFFICIAL_SUBSCRIPTION'))
      || text.includes('get_coding_plan_quota')
      || (isZhAsset(key) && text.includes('usageScript'))
    if (!presetChunk && !iconChunk && !usageChunk) continue
    try {
      programs.push({
        key,
        program: parse(text, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true }) as unknown as AstNode,
      })
    } catch {
      /* a non-JS or malformed asset chunk is skipped */
    }
  }
  return programs
}

function propertyKey(node: AstNode): string | undefined {
  const key = node.key as AstNode | undefined
  if (key === undefined) return undefined
  if (key.type === 'Identifier' && typeof key.name === 'string') return key.name
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value
  return undefined
}

function functionAst(name: string, node: AstNode): boolean {
  return (node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression' || node.type === 'FunctionDeclaration')
    && Array.isArray(node.params)
    && name.length > 0
}

interface EvalEnv {
  bindings: Map<string, AstNode>
  functions: Map<string, AstNode>
  values: Map<string, unknown>
  calls: Map<string, unknown>
  evaluating: Set<string>
}

function createEnv(program: AstNode): EvalEnv {
  const env: EvalEnv = {
    bindings: new Map(),
    functions: new Map(),
    values: new Map(),
    calls: new Map(),
    evaluating: new Set(),
  }
  const body = Array.isArray(program.body) ? program.body as AstNode[] : []
  for (const raw of body) {
    let statement = raw
    if (statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration') {
      const declaration = statement.declaration as AstNode | null | undefined
      if (declaration === null || declaration === undefined) continue
      statement = declaration
    }
    if (statement.type === 'VariableDeclaration' && Array.isArray(statement.declarations)) {
      for (const declarator of statement.declarations as AstNode[]) {
        const id = declarator.id as AstNode | undefined
        const init = declarator.init as AstNode | null | undefined
        if (id?.type !== 'Identifier' || typeof id.name !== 'string' || init === null || init === undefined) continue
        env.bindings.set(id.name, init)
        if (functionAst(id.name, init)) env.functions.set(id.name, init)
      }
    } else if (statement.type === 'FunctionDeclaration') {
      const id = statement.id as AstNode | undefined
      if (id?.type === 'Identifier' && typeof id.name === 'string' && functionAst(id.name, statement)) {
        env.bindings.set(id.name, statement)
        env.functions.set(id.name, statement)
      }
    }
  }
  return env
}

function evalIdentifier(name: string, env: EvalEnv): unknown {
  if (name === 'undefined') return undefined
  if (env.values.has(name)) return env.values.get(name)
  if (env.evaluating.has(name)) throw new Error('circular definition')
  const init = env.bindings.get(name)
  if (init === undefined) throw new Error(`unknown identifier ${name}`)
  if (env.functions.has(name)) throw new Error(`function used as value ${name}`)
  env.evaluating.add(name)
  try {
    const value = evalLiteral(init, env)
    env.values.set(name, value)
    return value
  } finally {
    env.evaluating.delete(name)
  }
}

function evalFunction(name: string, env: EvalEnv): unknown {
  if (env.calls.has(name)) return env.calls.get(name)
  const fn = env.functions.get(name)
  if (fn === undefined) throw new Error(`unknown call ${name}`)
  if (env.calls.has(`pending:${name}`)) throw new Error('circular call')
  env.calls.set(`pending:${name}`, true)
  try {
    const body = fn.body as AstNode
    let value: unknown
    if (body.type === 'BlockStatement') {
      const statements = Array.isArray(body.body) ? body.body as AstNode[] : []
      const returns = statements.filter(s => s.type === 'ReturnStatement')
      if (statements.length !== 1 || returns.length !== 1) {
        throw new Error('unsupported function body')
      }
      const argument = returns[0].argument as AstNode | null | undefined
      value = argument === null || argument === undefined ? undefined : evalLiteral(argument, env)
    } else {
      value = evalLiteral(body, env)
    }
    env.calls.set(name, value)
    return value
  } finally {
    env.calls.delete(`pending:${name}`)
  }
}

function evalFunctionCall(fn: AstNode, args: readonly unknown[], env: EvalEnv): unknown {
  const params = Array.isArray(fn.params) ? fn.params as AstNode[] : []
  const values = new Map(env.values)
  for (let i = 0; i < params.length; i++) {
    const param = params[i]
    if (param.type === 'Identifier' && typeof param.name === 'string') {
      values.set(param.name, args[i])
    } else if (param.type === 'AssignmentPattern') {
      const left = param.left as AstNode | undefined
      if (left?.type !== 'Identifier' || typeof left.name !== 'string') throw new Error('unsupported parameter')
      values.set(left.name, args[i] === undefined ? evalLiteral(param.right as AstNode, env) : args[i])
    } else {
      throw new Error('unsupported parameter')
    }
  }
  const child: EvalEnv = {
    bindings: env.bindings,
    functions: env.functions,
    values,
    calls: new Map(),
    evaluating: new Set(env.evaluating),
  }
  const body = fn.body as AstNode
  if (body.type === 'BlockStatement') {
    const statements = Array.isArray(body.body) ? body.body as AstNode[] : []
    const returns = statements.filter(s => s.type === 'ReturnStatement')
    if (statements.length !== 1 || returns.length !== 1) throw new Error('unsupported function body')
    const argument = returns[0].argument as AstNode | null | undefined
    return argument === null || argument === undefined ? undefined : evalLiteral(argument, child)
  }
  return evalLiteral(body, child)
}

function evalCall(node: AstNode, env: EvalEnv): unknown {
  const callee = node.callee as AstNode | undefined
  const args = Array.isArray(node.arguments) ? node.arguments as AstNode[] : []
  const values = args.map((arg) => {
    if (arg.type === 'SpreadElement') throw new Error('spread call unsupported')
    return evalLiteral(arg, env)
  })
  if (callee?.type === 'Identifier' && typeof callee.name === 'string' && env.functions.has(callee.name)) {
    const fn = env.functions.get(callee.name) as AstNode
    const params = Array.isArray(fn.params) ? fn.params as AstNode[] : []
    if (values.length === 0 && params.length === 0) return evalFunction(callee.name, env)
    return evalFunctionCall(fn, values, env)
  }
  // cc-switch's model constructor `y(catalogKey, { id, name, … })`.
  if (values.length === 2 && typeof values[0] === 'string' && isRecord(values[1]) && typeof values[1].id === 'string') {
    return values[1]
  }
  throw new Error('unsupported call expression')
}

function evalLiteral(node: AstNode, env: EvalEnv): unknown {
  switch (node.type) {
    case 'Literal':
      return node.value
    case 'Identifier':
      if (typeof node.name !== 'string') throw new Error('invalid identifier')
      return evalIdentifier(node.name, env)
    case 'UnaryExpression': {
      const argument = evalLiteral(node.argument as AstNode, env)
      if (node.operator === '!') return !argument
      if (node.operator === '-') return -(argument as number)
      if (node.operator === '+') return Number(argument)
      if (node.operator === 'void') return undefined
      throw new Error(`unsupported unary ${String(node.operator)}`)
    }
    case 'BinaryExpression': {
      const left = evalLiteral(node.left as AstNode, env)
      const right = evalLiteral(node.right as AstNode, env)
      if (node.operator === '+') {
        if (typeof left === 'string' || typeof right === 'string') return String(left) + String(right)
        return (left as number) + (right as number)
      }
      throw new Error(`unsupported binary ${String(node.operator)}`)
    }
    case 'LogicalExpression': {
      const left = evalLiteral(node.left as AstNode, env)
      if (node.operator === '||') return left || evalLiteral(node.right as AstNode, env)
      if (node.operator === '&&') return left && evalLiteral(node.right as AstNode, env)
      if (node.operator === '??') return left ?? evalLiteral(node.right as AstNode, env)
      throw new Error(`unsupported logical ${String(node.operator)}`)
    }
    case 'NewExpression': {
      const callee = node.callee as AstNode | undefined
      if (callee?.type === 'Identifier' && callee.name === 'RegExp') {
        const args = (Array.isArray(node.arguments) ? node.arguments as AstNode[] : []).map(a => evalLiteral(a, env))
        const source = typeof args[0] === 'string' ? args[0] : ''
        const flags = typeof args[1] === 'string' ? args[1] : undefined
        return new RegExp(source, flags)
      }
      throw new Error('unsupported new expression')
    }
    case 'TaggedTemplateExpression': {
      const tag = node.tag as AstNode
      const isStringRaw = tag.type === 'MemberExpression' && tag.computed !== true
        && (tag.object as AstNode | undefined)?.type === 'Identifier'
        && (tag.object as AstNode).name === 'String'
        && (tag.property as AstNode | undefined)?.type === 'Identifier'
        && (tag.property as AstNode).name === 'raw'
      if (!isStringRaw) throw new Error('unsupported tagged template')
      const quasi = node.quasi as AstNode
      const quasis = Array.isArray(quasi.quasis) ? quasi.quasis as AstNode[] : []
      const expressions = Array.isArray(quasi.expressions) ? quasi.expressions as AstNode[] : []
      let out = ''
      for (let i = 0; i < quasis.length; i++) {
        const quasi = quasis[i]
        const value = isRecord(quasi.value) ? quasi.value.raw : ''
        out += typeof value === 'string' ? value : ''
        const expression = expressions.at(i)
        if (expression !== undefined) out += String(evalLiteral(expression, env))
      }
      return out
    }
    case 'ArrayExpression': {
      const items = Array.isArray(node.elements) ? node.elements as Array<AstNode | null> : []
      const out: unknown[] = []
      for (const item of items) {
        if (item === null) { out.push(undefined); continue }
        if (item.type === 'SpreadElement') {
          const spread = evalLiteral(item.argument as AstNode, env)
          if (!Array.isArray(spread)) throw new Error('unsupported spread')
          out.push(...(spread as unknown[]))
          continue
        }
        out.push(evalLiteral(item, env))
      }
      return out
    }
    case 'ObjectExpression': {
      const out: Record<string, unknown> = {}
      const props = Array.isArray(node.properties) ? node.properties as AstNode[] : []
      for (const prop of props) {
        if (prop.type === 'SpreadElement') {
          const spread = evalLiteral(prop.argument as AstNode, env)
          if (!isRecord(spread)) throw new Error('unsupported spread')
          for (const [key, value] of Object.entries(spread)) {
            Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true })
          }
          continue
        }
        if (prop.type !== 'Property' || prop.kind !== 'init' || prop.method === true) throw new Error('unsupported property')
        const key = prop.computed === true
          ? String(evalLiteral(prop.key as AstNode, env))
          : propertyKey(prop)
        if (key === undefined) throw new Error('unsupported key')
        const value = evalLiteral(prop.value as AstNode, env)
        Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true })
      }
      return out
    }
    case 'CallExpression':
      return evalCall(node, env)
    case 'TemplateLiteral': {
      const quasis = Array.isArray(node.quasis) ? node.quasis as AstNode[] : []
      const expressions = Array.isArray(node.expressions) ? node.expressions as AstNode[] : []
      let out = ''
      for (let i = 0; i < quasis.length; i++) {
        const quasi = quasis[i]
        const value = isRecord(quasi.value) ? quasi.value.cooked ?? quasi.value.raw : ''
        out += typeof value === 'string' ? value : ''
        const expression = expressions.at(i)
        if (expression !== undefined) out += String(evalLiteral(expression, env))
      }
      return out
    }
    default:
      throw new Error(`unsupported expression ${node.type}`)
  }
}

function hasProperty(node: AstNode, name: string): boolean {
  const props = Array.isArray(node.properties) ? node.properties as AstNode[] : []
  return props.some(prop => prop.type === 'Property' && prop.computed !== true && propertyKey(prop) === name)
}

function isPresetArray(node: AstNode): boolean {
  if (node.type !== 'ArrayExpression' || !Array.isArray(node.elements)) return false
  return (node.elements as Array<AstNode | null>).some(element =>
    isAstNode(element) && element.type === 'ObjectExpression'
    && hasProperty(element, 'name') && hasProperty(element, 'settingsConfig'))
}

/** Extract preset objects from one JS chunk with Acorn's standard parser. */
export function extractPresetsFromJs(source: string): Record<string, unknown>[] {
  return extractAstData(parsePrograms([{ key: '', text: source }])).presets
}

// ── Preset mapping ───────────────────────────────────────────────────────────

const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

function uniqueId(base: string, used: Set<string>): string {
  const root = base || 'provider'
  let id = root
  for (let n = 2; used.has(id); n++) id = `${root}-${n}`
  used.add(id)
  return id
}

function presetModels(p: Record<string, unknown>, cfg: Record<string, unknown>, env: Record<string, unknown> | undefined): string[] {
  const ids: string[] = []
  const push = (v: unknown): void => {
    if (typeof v !== 'string') return
    const id = v.trim().replace(/\[1m\]$/i, '').trim()
    if (id) ids.push(id)
  }
  if (env) for (const key of ENV_MODEL_KEYS) push(env[key])
  for (const source of [cfg.models, p.models]) {
    if (Array.isArray(source)) {
      for (const item of source) {
        if (typeof item === 'string') push(item)
        else if (isRecord(item)) push(item.id)
      }
    } else if (isRecord(source)) {
      for (const key of Object.keys(source)) push(key)
    }
  }
  return [...new Set(ids)].slice(0, MAX_MODELS)
}

function mapPreset(p: Record<string, unknown>): Omit<ProviderPresetItem, 'id'> | null {
  const name = str(p.name)
  const cfg = isRecord(p.settingsConfig) ? p.settingsConfig : null
  if (!name || !cfg) return null
  const env = isRecord(cfg.env) ? cfg.env : undefined
  const baseUrl =
    str(cfg.baseURL) ?? str(cfg.baseUrl) ?? str(cfg.base_url) ??
    str(env?.ANTHROPIC_BASE_URL) ?? str(env?.OPENAI_BASE_URL) ?? str(env?.GEMINI_BASE_URL)
  if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) return null
  // cc-switch states the wire format on the row (`apiFormat`, or the pi-ai
  // protocol id in `settingsConfig.api`). Rows of its own app families carry
  // neither and speak that family's format, told by the env it configures.
  const api = wireApi(str(p.apiFormat) ?? str(cfg.api))
    ?? (env && (str(env.ANTHROPIC_BASE_URL) || str(env.ANTHROPIC_AUTH_TOKEN)) ? 'anthropic' : 'openai_chat')
  const icon = str(p.icon)
  const iconColor = str(p.iconColor)
  const category = str(p.category)
  const websiteUrl = str(p.websiteUrl)
  const apiKeyField = str(p.apiKeyField) ?? 'ANTHROPIC_AUTH_TOKEN'
  return {
    name,
    baseUrl,
    api,
    ...(icon ? { icon } : {}),
    ...(iconColor ? { iconColor } : {}),
    ...(category ? { category } : {}),
    ...(websiteUrl ? { websiteUrl } : {}),
    apiKeyField,
    models: presetModels(p, cfg, env),
  }
}

/** Pure mapper over extracted cc-switch preset objects: dedupes by name, merges
 *  model ids from same-name rows across app families, builds unique slugs and
 *  whitelists display fields only. */
export function mapCcSwitchPresets(presets: readonly Record<string, unknown>[]): ProviderPresetItem[] {
  const byName = new Map<string, { id: string; item: Omit<ProviderPresetItem, 'id'>; models: Set<string> }>()
  const entries: Array<{ id: string; item: Omit<ProviderPresetItem, 'id'>; models: Set<string> }> = []
  const usedIds = new Set<string>()
  for (const raw of presets) {
    const mapped = mapPreset(raw)
    if (!mapped) continue
    const existing = byName.get(mapped.name)
    if (existing) {
      for (const model of mapped.models) existing.models.add(model)
      continue
    }
    const entry = { id: uniqueId(slug(mapped.name), usedIds), item: mapped, models: new Set(mapped.models) }
    byName.set(mapped.name, entry)
    entries.push(entry)
  }
  return entries.map(entry => ({
    id: entry.id,
    ...entry.item,
    models: [...entry.models].slice(0, MAX_MODELS),
    source: 'cc-switch',
  }))
}

// ── Add-provider form vocabulary (extracted) ────────────────────────────────

/** cc-switch's form enums paired with the locale keys its language bundle
 *  labels them with. */
const API_FORMAT_LABEL_KEYS: ReadonlyArray<readonly [string, string]> = [
  ['anthropic', 'apiFormatAnthropic'],
  ['openai_chat', 'apiFormatOpenAIChat'],
  ['openai_responses', 'apiFormatOpenAIResponses'],
  ['gemini_native', 'apiFormatGeminiNative'],
]
const AUTH_FIELD_LABEL_KEYS: ReadonlyArray<readonly [string, string]> = [
  ['ANTHROPIC_AUTH_TOKEN', 'authFieldAuthToken'],
  ['ANTHROPIC_API_KEY', 'authFieldApiKey'],
]
const CATEGORY_LABEL_KEYS: ReadonlyArray<readonly [string, string]> = [
  ['official', 'categoryOfficial'],
  ['cn_official', 'categoryCnOfficial'],
  ['aggregator', 'categoryAggregation'],
  ['third_party', 'categoryThirdParty'],
]
const FORM_LABEL_KEYS = new Set(
  [...API_FORMAT_LABEL_KEYS, ...AUTH_FIELD_LABEL_KEYS, ...CATEGORY_LABEL_KEYS].map(([, key]) => key),
)

function collectFormLabels(value: unknown, labels: Record<string, string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectFormLabels(item, labels)
    return
  }
  if (!isRecord(value)) return
  for (const [key, item] of Object.entries(value)) {
    if (FORM_LABEL_KEYS.has(key) && typeof item === 'string') labels[key] = item
    else collectFormLabels(item, labels)
  }
}

/** Form vocabulary from the zh locale bundle's JSON literal, plus categories
 *  the extracted presets declare beyond the labelled set. */
function extractFormConfig(programs: readonly ParsedChunk[], presets: readonly ProviderPresetItem[]): ProviderFormConfig {
  const labels: Record<string, string> = {}
  for (const { key, program } of programs) {
    if (!isZhAsset(key)) continue
    visitAst(program, (node) => {
      if (node.type === 'Literal' && typeof node.value === 'string') {
        if (!node.value.includes('"apiFormatAnthropic"')) return
        try {
          collectFormLabels(JSON.parse(node.value) as unknown, labels)
        } catch {
          /* not the locale JSON literal */
        }
        return
      }
      if (node.type !== 'ObjectExpression') return
      for (const prop of Array.isArray(node.properties) ? node.properties as AstNode[] : []) {
        if (prop.type !== 'Property' || prop.computed === true) continue
        const labelKey = propertyKey(prop)
        const value = prop.value as AstNode | undefined
        if (labelKey !== undefined && FORM_LABEL_KEYS.has(labelKey) && value?.type === 'Literal' && typeof value.value === 'string') {
          labels[labelKey] = value.value
        }
      }
    })
  }
  const options = (pairs: ReadonlyArray<readonly [string, string]>): ProviderFormOption[] =>
    pairs.map(([value, labelKey]) => ({ value, label: labels[labelKey] ?? value }))
  const categories = options(CATEGORY_LABEL_KEYS)
  const seen = new Set(categories.map(item => item.value))
  for (const preset of presets) {
    if (!preset.category || seen.has(preset.category)) continue
    seen.add(preset.category)
    categories.push({ value: preset.category, label: preset.category })
  }
  return {
    apiFormats: options(API_FORMAT_LABEL_KEYS),
    categories,
    authFields: options(AUTH_FIELD_LABEL_KEYS),
  }
}

/** Extract the add-provider form vocabulary from JS chunk sources. */
export function extractFormConfigFromJs(
  sources: ReadonlyArray<{ key: string; text: string }>,
  presets: readonly ProviderPresetItem[] = [],
): ProviderFormConfig {
  return extractFormConfig(parsePrograms(sources), presets)
}

// ── Icon extraction ──────────────────────────────────────────────────────────

function contentTypeFor(file: string): string {
  const ext = file.slice(file.lastIndexOf('.') + 1).toLowerCase()
  switch (ext) {
    case 'svg': return 'image/svg+xml'
    case 'png': return 'image/png'
    case 'jpg':
    case 'jpeg': return 'image/jpeg'
    case 'webp': return 'image/webp'
    case 'gif': return 'image/gif'
    case 'ico': return 'image/x-icon'
    default: return 'application/octet-stream'
  }
}

// ── Icon source extraction (AST) ────────────────────────────────────────────

interface AssetSource {
  file?: string
  dataUrl?: string
}

function assetSourceFromAst(node: AstNode, env: EvalEnv): AssetSource | null {
  if (node.type === 'Literal' && typeof node.value === 'string' && node.value.startsWith('data:image/')) {
    return { dataUrl: node.value }
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = node.left as AstNode
    const right = node.right as AstNode
    const leftEmpty = left.type === 'Literal' && left.value === ''
    const rightEmpty = right.type === 'Literal' && right.value === ''
    if (leftEmpty) return assetSourceFromAst(right, env)
    if (rightEmpty) return assetSourceFromAst(left, env)
  }
  if (node.type === 'MemberExpression' && node.computed !== true) {
    const property = node.property as AstNode | undefined
    if (property?.type === 'Identifier' && property.name === 'href') {
      const object = node.object as AstNode | undefined
      if (object?.type === 'NewExpression') {
        const callee = object.callee as AstNode | undefined
        const args = Array.isArray(object.arguments) ? object.arguments as AstNode[] : []
        const first = args.at(0)
        if (callee?.type === 'Identifier' && callee.name === 'URL' && first !== undefined) {
          try {
            const path = evalLiteral(first, env)
            if (typeof path === 'string') return { file: path }
          } catch {
            return null
          }
        }
      }
    }
  }
  return null
}

function collectAssetSources(program: AstNode, env: EvalEnv): Map<string, AssetSource> {
  const sources = new Map<string, AssetSource>()
  visitAst(program, (node) => {
    if (node.type === 'VariableDeclarator') {
      const id = node.id as AstNode | undefined
      const init = node.init as AstNode | null | undefined
      if (id?.type === 'Identifier' && typeof id.name === 'string' && isAstNode(init)) {
        const source = assetSourceFromAst(init, env)
        if (source !== null) sources.set(id.name, source)
      }
    } else if (node.type === 'AssignmentExpression') {
      const left = node.left as AstNode | undefined
      const right = node.right as AstNode | undefined
      if (left?.type === 'Identifier' && typeof left.name === 'string' && isAstNode(right)) {
        const source = assetSourceFromAst(right, env)
        if (source !== null) sources.set(left.name, source)
      }
    }
  })
  return sources
}

interface ExtractedAst {
  presets: Record<string, unknown>[]
  inlineSvgIcons: Map<string, string>
  assetIcons: Map<string, AssetSource>
  iconMetadata: Map<string, ProviderIconItem>
}

function isMetadataMap(node: AstNode): boolean {
  if (node.type !== 'ObjectExpression') return false
  const props = Array.isArray(node.properties) ? node.properties as AstNode[] : []
  return props.some((prop) => {
    if (prop.type !== 'Property') return false
    const value = prop.value as AstNode | undefined
    if (!isAstNode(value) || value.type !== 'ObjectExpression') return false
    return hasProperty(value, 'name') && hasProperty(value, 'displayName')
  })
}

/** One AST walk per parsed chunk for presets, inline SVG icons, embedded
 *  asset icons and icon metadata (using Acorn's standard AST). */
function extractAstData(programs: readonly ParsedChunk[]): ExtractedAst {
  const presets: Record<string, unknown>[] = []
  const inlineSvgIcons = new Map<string, string>()
  const assetIcons = new Map<string, AssetSource>()
  const iconMetadata = new Map<string, ProviderIconItem>()
  for (const { program } of programs) {
    const env = createEnv(program)
    const sources = collectAssetSources(program, env)
    visitAst(program, (node) => {
      if (node.type === 'ArrayExpression') {
        if (!isPresetArray(node)) return
        const elements = node.elements as Array<AstNode | null>
        for (const element of elements) {
          if (!isAstNode(element)) continue
          try {
            const value = evalLiteral(element, env)
            if (isRecord(value) && typeof value.name === 'string' && isRecord(value.settingsConfig)) presets.push(value)
          } catch {
            /* unsupported preset entry — skip it */
          }
        }
        return
      }
      if (node.type !== 'ObjectExpression') return
      if (isMetadataMap(node)) {
        try {
          const value = evalLiteral(node, env)
          if (isRecord(value)) {
            for (const [key, entry] of Object.entries(value)) {
              if (!isRecord(entry) || typeof entry.name !== 'string' || typeof entry.displayName !== 'string') continue
              const keywords = Array.isArray(entry.keywords)
                ? entry.keywords.filter((item): item is string => typeof item === 'string')
                : undefined
              const defaultColor = str(entry.defaultColor)
              const category = str(entry.category)
              iconMetadata.set(key, {
                id: key,
                name: str(entry.displayName) ?? str(entry.name) ?? key,
                ...(keywords && keywords.length > 0 ? { keywords } : {}),
                ...(defaultColor ? { defaultColor } : {}),
                ...(category ? { category } : {}),
              })
            }
          }
        } catch {
          /* not one plain metadata map */
        }
      }
      const props = Array.isArray(node.properties) ? node.properties as AstNode[] : []
      const svgCount = props.filter((prop) => {
        if (prop.type !== 'Property') return false
        const value = prop.value as AstNode | undefined
        if (value?.type === 'Literal') return typeof value.value === 'string' && value.value.includes('<svg')
        if (value?.type === 'TemplateLiteral') {
          const quasis = Array.isArray(value.quasis) ? value.quasis as AstNode[] : []
          return quasis.some(quasi => isRecord(quasi.value) && typeof quasi.value.cooked === 'string' && quasi.value.cooked.includes('<svg'))
        }
        return false
      }).length
      if (svgCount >= 5) {
        try {
          const value = evalLiteral(node, env)
          if (isRecord(value)) {
            for (const [key, svg] of Object.entries(value)) {
              if (typeof svg === 'string' && svg.includes('<svg')) inlineSvgIcons.set(key, svg)
            }
          }
        } catch {
          /* not a plain svg map */
        }
      }
      if (sources.size > 0) {
        const matched: Array<[string, AssetSource]> = []
        for (const prop of props) {
          if (prop.type !== 'Property') continue
          const key = prop.computed === true ? undefined : propertyKey(prop)
          const value = prop.value as AstNode | undefined
          if (key === undefined || value?.type !== 'Identifier' || typeof value.name !== 'string') continue
          const source = sources.get(value.name)
          if (source !== undefined) matched.push([key, source])
        }
        // A slug → asset map, not a one-off component prop like `{ src: asset }`.
        if (matched.length >= 2 && matched.length * 2 >= props.length) {
          for (const [key, source] of matched) assetIcons.set(key, source)
        }
      }
    })
  }
  return { presets, inlineSvgIcons, assetIcons, iconMetadata }
}

/** Extract the local app's icon metadata map from JS chunks without eval. */
export function extractIconMetadataFromJs(texts: readonly string[]): Map<string, ProviderIconItem> {
  return extractAstData(parsePrograms(texts.map(text => ({ key: '', text })))).iconMetadata
}

// ── Usage-query metadata extraction ─────────────────────────────────────────

/** Flat keys read off the source's `usage` translation bundle (the rest of that
 *  bundle belongs to the usage-stats page, not provider usage rows). */
const USAGE_STRING_KEYS = [
  'planUsage',
  'queryFailed',
  'refreshUsage',
  'invalid',
  'total',
  'used',
  'remaining',
  'justNow',
  'minutesAgo',
  'hoursAgo',
  'daysAgo',
  'multiplePlans',
  'expand',
  'collapse',
] as const

function flattenStrings(value: Record<string, unknown>, prefix: string, out: Record<string, string>): void {
  for (const [key, item] of Object.entries(value)) {
    const path = prefix === '' ? key : `${prefix}.${key}`
    if (typeof item === 'string') out[path] = item
    else if (isRecord(item)) flattenStrings(item, path, out)
  }
}

function isDetectionTable(node: AstNode): boolean {
  if (node.type !== 'ArrayExpression' || !Array.isArray(node.elements) || node.elements.length === 0) return false
  return (node.elements as Array<AstNode | null>).every(element =>
    isAstNode(element) && element.type === 'ObjectExpression'
    && hasProperty(element, 'id') && hasProperty(element, 'label') && hasProperty(element, 'pattern'))
}

function asUsageDetectors(value: unknown): UsageDetector[] | null {
  if (!Array.isArray(value)) return null
  const out: UsageDetector[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== 'string') return null
    let pattern: UsageDetector['pattern'] = null
    if (item.pattern instanceof RegExp) {
      pattern = { source: item.pattern.source, flags: item.pattern.flags }
    } else if (isRecord(item.pattern) && typeof item.pattern.source === 'string') {
      pattern = { source: item.pattern.source, flags: typeof item.pattern.flags === 'string' ? item.pattern.flags : '' }
    }
    out.push({
      id: item.id,
      label: typeof item.label === 'string' ? item.label : item.id,
      pattern,
      ...(item.enabledByDefault === true ? { enabledByDefault: true } : {}),
    })
  }
  return out
}

interface DetectionTable {
  name: string
  detectors: UsageDetector[]
}

function evaluateDetectionTables(env: EvalEnv): DetectionTable[] {
  const tables: DetectionTable[] = []
  for (const [name, init] of env.bindings) {
    if (!isDetectionTable(init)) continue
    try {
      const detectors = asUsageDetectors(evalLiteral(init, env))
      if (detectors !== null) tables.push({ name, detectors })
    } catch {
      /* an unsupported table — skip it */
    }
  }
  return tables
}

type DetectionRole = 'codingPlan' | 'balance'

interface FunctionGraphNode {
  refs: Set<string>
  role: DetectionRole | null
  templateKey: string | null
}

/** Function bodies as reference sets plus the seeding role and template enum
 *  key their object literals mark (`codingPlanProvider` vs an enabled-by-default
 *  balance seed). */
function functionGraph(env: EvalEnv): Map<string, FunctionGraphNode> {
  const graph = new Map<string, FunctionGraphNode>()
  for (const [name, fn] of env.functions) {
    const refs = new Set<string>()
    let role: DetectionRole | null = null
    let templateKey: string | null = null
    visitAst(fn, (node) => {
      if (node.type === 'Identifier' && typeof node.name === 'string') {
        refs.add(node.name)
        if (node.name === 'enabledByDefault' && role === null) role = 'balance'
      }
      if (node.type !== 'ObjectExpression') return
      for (const prop of Array.isArray(node.properties) ? node.properties as AstNode[] : []) {
        if (prop.type !== 'Property' || prop.computed === true) continue
        const key = propertyKey(prop)
        if (key === 'codingPlanProvider') role = 'codingPlan'
        if (key !== 'templateType') continue
        const value = prop.value as AstNode | undefined
        if (value?.type === 'MemberExpression' && value.computed !== true) {
          const propName = value.property as AstNode | undefined
          if (propName?.type === 'Identifier' && typeof propName.name === 'string') templateKey = propName.name
        }
      }
    })
    graph.set(name, { refs, role, templateKey })
  }
  return graph
}

/** Template enum key a role's seeding function marks, when extractable. */
function seederTemplateKey(
  role: DetectionRole,
  graphs: ReadonlyArray<ReadonlyMap<string, FunctionGraphNode>>,
): string | null {
  for (const graph of graphs) {
    for (const node of graph.values()) {
      if (node.role === role && node.templateKey !== null) return node.templateKey
    }
  }
  return null
}

function detectorTableFor(
  role: DetectionRole,
  tables: readonly DetectionTable[],
  graph: ReadonlyMap<string, FunctionGraphNode>,
): UsageDetector[] | null {
  const byName = new Map(tables.map(table => [table.name, table.detectors]))
  const queue = [...graph.entries()].filter(([, node]) => node.role === role).map(([name]) => name)
  const seen = new Set<string>()
  while (queue.length > 0) {
    const name = queue.pop() as string
    if (seen.has(name)) continue
    seen.add(name)
    const node = graph.get(name)
    if (node === undefined) continue
    for (const ref of node.refs) {
      const detectors = byName.get(ref)
      if (detectors !== undefined) return detectors
      if (graph.has(ref)) queue.push(ref)
    }
  }
  return null
}

/** Template-literal text with cc-switch's translation calls (`e("key")`)
 *  resolved against the extracted string table. */
function templateText(node: AstNode, env: EvalEnv, strings: Readonly<Record<string, string>>): string {
  const quasis = Array.isArray(node.quasis) ? node.quasis as AstNode[] : []
  const expressions = Array.isArray(node.expressions) ? node.expressions as AstNode[] : []
  let out = ''
  for (let i = 0; i < quasis.length; i++) {
    const quasi = quasis[i]
    const value = isRecord(quasi.value) ? quasi.value.cooked ?? quasi.value.raw : ''
    out += typeof value === 'string' ? value : ''
    const expression = expressions.at(i)
    if (expression === undefined) continue
    const args = expression.type === 'CallExpression' && Array.isArray(expression.arguments)
      ? expression.arguments as AstNode[]
      : []
    const first = args.at(0)
    if (args.length === 1 && first?.type === 'Literal' && typeof first.value === 'string' && first.value.includes('.')) {
      out += strings[first.value] ?? ''
    } else {
      out += String(evalLiteral(expression, env))
    }
  }
  return out
}

function propertyKeys(node: AstNode): string[] {
  return (Array.isArray(node.properties) ? node.properties as AstNode[] : [])
    .filter(prop => prop.type === 'Property' && prop.computed !== true)
    .map(prop => propertyKey(prop))
    .filter((key): key is string => key !== undefined)
}

/** One walk over the already-parsed cc-switch chunks for the usage-query
 *  configuration: base-URL detector tables, template scripts and labels,
 *  defaults, and the translation strings the console renders them with. */
function extractUsageConfigFromChunks(programs: readonly ParsedChunk[]): ProviderUsageConfig {
  const strings: Record<string, string> = {}
  const enumMap: Record<string, string> = {}
  const labelKeys: Record<string, string> = {}
  const codes: Record<string, string> = {}
  const allTables: DetectionTable[] = []
  const graphs: Array<Map<string, FunctionGraphNode>> = []
  const usageScriptNodes: Array<{ node: AstNode; env: EvalEnv }> = []
  const subscriptionNodes: Array<{ node: AstNode; env: EvalEnv }> = []
  const quotaNodes: Array<{ node: AstNode; env: EvalEnv }> = []
  const enumNodes: Array<{ node: AstNode; env: EvalEnv }> = []
  const defaultNodes: Array<{ node: AstNode; env: EvalEnv }> = []
  const tierMapNodes: Array<{ node: AstNode; env: EvalEnv }> = []
  const computedKeyObjects: Array<{ node: AstNode; env: EvalEnv }> = []
  const usageLiterals: string[] = []
  const setNodes: AstNode[] = []

  const chunks = programs.map((chunk) => {
    const env = createEnv(chunk.program)
    const graph = functionGraph(env)
    graphs.push(graph)
    return {
      zh: isZhAsset(chunk.key),
      program: chunk.program,
      env,
      graph,
      tables: evaluateDetectionTables(env),
    }
  })

  for (const { zh, program, env, tables } of chunks) {
    visitAst(program, (node) => {
      if (node.type === 'ObjectExpression') {
        const keys = propertyKeys(node)
        if (zh) {
          if (keys.includes('templateCustom') && keys.includes('tokenPlanHint')) usageScriptNodes.push({ node, env })
          if (keys.includes('fiveHour') && keys.includes('resetsIn')) subscriptionNodes.push({ node, env })
          if (keys.includes('tierLeft') && keys.includes('failed')) quotaNodes.push({ node, env })
        }
        if (
          keys.includes('CUSTOM') && keys.includes('GENERAL') && keys.includes('NEW_API')
          && keys.includes('TOKEN_PLAN') && keys.includes('BALANCE') && keys.includes('OFFICIAL_SUBSCRIPTION')
        ) {
          enumNodes.push({ node, env })
        }
        if (
          keys.length === 5
          && keys.includes('enabled') && keys.includes('language') && keys.includes('code')
          && keys.includes('timeout') && keys.includes('autoQueryInterval')
        ) {
          defaultNodes.push({ node, env })
        }
        const fiveHour = (Array.isArray(node.properties) ? node.properties as AstNode[] : [])
          .find(prop => prop.type === 'Property' && prop.computed !== true && propertyKey(prop) === 'five_hour')
        const fiveHourValue = fiveHour?.value as AstNode | undefined
        if (
          fiveHourValue?.type === 'Literal'
          && typeof fiveHourValue.value === 'string' && fiveHourValue.value.startsWith('subscription.')
        ) {
          tierMapNodes.push({ node, env })
        }
        const computedProps = (Array.isArray(node.properties) ? node.properties as AstNode[] : []).filter((prop) => {
          if (prop.type !== 'Property' || prop.computed !== true) return false
          const key = prop.key as AstNode | undefined
          return key?.type === 'MemberExpression' && key.computed !== true
            && (key.property as AstNode | undefined)?.type === 'Identifier'
        })
        if (computedProps.length >= 4) computedKeyObjects.push({ node, env })
      }
      if (
        zh && node.type === 'Literal' && typeof node.value === 'string'
        && node.value.includes('"planUsage"') && node.value.includes('"queryFailed"')
      ) {
        usageLiterals.push(node.value)
      }
      if (node.type === 'NewExpression') setNodes.push(node)
    })
    if (tables.length > 0) allTables.push(...tables)
  }

  // Phase 1: strings, template enum, defaults, detector tables, tier label map.
  for (const { node, env } of usageScriptNodes) {
    try { const value = evalLiteral(node, env); if (isRecord(value)) flattenStrings(value, 'usageScript', strings) } catch { /* not plain */ }
  }
  for (const { node, env } of subscriptionNodes) {
    try { const value = evalLiteral(node, env); if (isRecord(value)) flattenStrings(value, 'subscription', strings) } catch { /* not plain */ }
  }
  for (const { node, env } of quotaNodes) {
    try { const value = evalLiteral(node, env); if (isRecord(value)) flattenStrings(value, 'quota', strings) } catch { /* not plain */ }
  }
  for (const text of usageLiterals) {
    try {
      const value = JSON.parse(text) as unknown
      if (isRecord(value)) {
        for (const key of USAGE_STRING_KEYS) {
          const item = value[key]
          if (typeof item === 'string') strings[`usage.${key}`] = item
        }
      }
    } catch { /* not the usage bundle */ }
  }
  for (const { node, env } of enumNodes) {
    if (Object.keys(enumMap).length > 0) break
    try {
      const value = evalLiteral(node, env)
      if (isRecord(value) && Object.values(value).every(item => typeof item === 'string')) {
        for (const [key, item] of Object.entries(value)) if (typeof item === 'string') enumMap[key] = item
      }
    } catch { /* not the template enum */ }
  }
  let defaults: Partial<UsageScript> = {}
  for (const { node, env } of defaultNodes) {
    try {
      const value = evalLiteral(node, env)
      if (!isRecord(value)) continue
      const parsed: Partial<UsageScript> = {}
      if (typeof value.enabled === 'boolean') parsed.enabled = value.enabled
      if (typeof value.language === 'string') parsed.language = value.language
      if (typeof value.code === 'string') parsed.code = value.code
      if (typeof value.timeout === 'number') parsed.timeout = value.timeout
      if (typeof value.autoQueryInterval === 'number') parsed.autoQueryInterval = value.autoQueryInterval
      if (Object.keys(parsed).length > 0) { defaults = parsed; break }
    } catch { /* not the defaults object */ }
  }
  let tierMap: Record<string, unknown> | null = null
  for (const { node, env } of tierMapNodes) {
    if (tierMap !== null) break
    try { const value = evalLiteral(node, env); if (isRecord(value)) tierMap = value } catch { /* not the tier map */ }
  }

  let codingPlans: UsageDetector[] | null = null
  let balances: UsageDetector[] | null = null
  for (const { graph, tables } of chunks) {
    if (tables.length === 0) continue
    if (codingPlans === null) codingPlans = detectorTableFor('codingPlan', tables, graph)
    if (balances === null) balances = detectorTableFor('balance', tables, graph)
  }
  if (codingPlans === null) {
    const table = allTables.find(entry => entry.detectors.some(detector => detector.pattern === null))
    if (table !== undefined) codingPlans = table.detectors
  }
  if (balances === null) {
    const table = allTables.find(entry => entry.detectors !== codingPlans)
    if (table !== undefined) balances = table.detectors
  }

  const keyByType: Record<string, string> = {}
  for (const [key, value] of Object.entries(enumMap)) keyByType[value] = key
  const enumTemplate = (key: string | null): string | undefined => (
    key !== null && Object.hasOwn(enumMap, key) ? enumMap[key] : undefined
  )
  const codingPlanTemplate = enumTemplate(seederTemplateKey('codingPlan', graphs))
  const balanceTemplate = enumTemplate(seederTemplateKey('balance', graphs))
  const freeformTemplate = enumTemplate('CUSTOM')

  // Phase 2: template scripts/label keys and the native-template set, once the
  // template enum and translation strings are known.
  for (const { node, env } of computedKeyObjects) {
    const props = (Array.isArray(node.properties) ? node.properties as AstNode[] : []).filter((prop) => {
      if (prop.type !== 'Property' || prop.computed !== true) return false
      const key = prop.key as AstNode | undefined
      return key?.type === 'MemberExpression' && key.computed !== true
        && (key.property as AstNode | undefined)?.type === 'Identifier'
    })
    const resolved: Array<{ type: string; prop: AstNode }> = []
    let valid = true
    for (const prop of props) {
      const propName = ((prop.key as AstNode).property as AstNode).name as string
      if (!Object.hasOwn(enumMap, propName)) { valid = false; break }
      resolved.push({ type: enumMap[propName], prop })
    }
    if (!valid) continue
    const hasTemplateLiteral = resolved.some(({ prop }) => (prop.value as AstNode | undefined)?.type === 'TemplateLiteral')
    const hasEmptyCode = resolved.some(({ prop }) => {
      const value = prop.value as AstNode | undefined
      return value?.type === 'Literal' && value.value === ''
    })
    const allLabelKeys = resolved.every(({ prop }) => {
      const value = prop.value as AstNode | undefined
      return value?.type === 'Literal' && typeof value.value === 'string' && value.value.startsWith('usageScript.template')
    })
    if (hasTemplateLiteral || hasEmptyCode) {
      for (const { type, prop } of resolved) {
        const value = prop.value as AstNode
        if (value.type === 'Literal' && typeof value.value === 'string') codes[type] = value.value
        else if (value.type === 'TemplateLiteral') codes[type] = templateText(value, env, strings)
      }
    } else if (allLabelKeys) {
      for (const { type, prop } of resolved) {
        const value = prop.value as AstNode
        if (value.type === 'Literal' && typeof value.value === 'string') labelKeys[type] = value.value
      }
    }
  }
  let nativeTypes: string[] | null = null
  for (const node of setNodes) {
    const callee = node.callee as AstNode | undefined
    const args = Array.isArray(node.arguments) ? node.arguments as AstNode[] : []
    const firstArg = args.at(0)
    if (callee?.type !== 'Identifier' || callee.name !== 'Set' || args.length !== 1 || firstArg?.type !== 'ArrayExpression') continue
    const elements = Array.isArray(firstArg.elements) ? firstArg.elements as Array<AstNode | null> : []
    const types = elements.map((element) => {
      if (element === null || element.type !== 'MemberExpression' || element.computed === true) return undefined
      const prop = element.property as AstNode | undefined
      return prop?.type === 'Identifier' && typeof prop.name === 'string' && Object.hasOwn(enumMap, prop.name)
        ? enumMap[prop.name]
        : undefined
    })
    if (
      types.length > 0 && types.every((type): type is string => typeof type === 'string')
      && codingPlanTemplate !== undefined && balanceTemplate !== undefined
      && types.includes(codingPlanTemplate) && types.includes(balanceTemplate)
    ) {
      nativeTypes = types
    }
  }

  const tierLabels: Record<string, string> = {}
  if (tierMap !== null) {
    for (const [name, key] of Object.entries(tierMap)) {
      if (typeof key === 'string') tierLabels[name] = strings[key] ?? key
    }
  }
  const nativeSet = new Set(
    nativeTypes ?? Object.entries(codes).filter(([, code]) => code === '').map(([type]) => type),
  )
  const templates: UsageTemplate[] = Object.entries(codes).map(([type, code]) => {
    const labelKey = Object.hasOwn(labelKeys, type) ? labelKeys[type] : ''
    return {
      type,
      key: Object.hasOwn(keyByType, type) ? keyByType[type] : type,
      label: labelKey === '' ? type : strings[labelKey] ?? type,
      code,
      native: nativeSet.has(type),
      freeform: freeformTemplate !== undefined && type === freeformTemplate,
    }
  })
  return {
    templates,
    defaults,
    codingPlans: codingPlans ?? [],
    balances: balances ?? [],
    ...(codingPlanTemplate === undefined ? {} : { codingPlanTemplate }),
    ...(balanceTemplate === undefined ? {} : { balanceTemplate }),
    strings,
    tierLabels,
  }
}

/** Extract the usage-query configuration from JS chunk sources (the temp-cache
 *  / selfcheck entry; the exe pass feeds the same chunks). */
export function extractUsageConfigFromJs(sources: ReadonlyArray<{ key: string; text: string }>): ProviderUsageConfig {
  return extractUsageConfigFromChunks(parsePrograms(sources))
}

/** Run a provider source's extracted base-URL detectors in their own order. */
export function detectUsageProvider(detectors: readonly UsageDetector[], value: string): UsageDetector | undefined {
  for (const detector of detectors) {
    if (detector.pattern === null) continue
    if (new RegExp(detector.pattern.source, detector.pattern.flags).test(value)) return detector
  }
  return undefined
}

function resolveAssetIcon(source: AssetSource, keyEnds: ReadonlyMap<string, number>, binary: Buffer): CcSwitchIcon | null {
  if (source.dataUrl) {
    const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(source.dataUrl)
    if (!m) return null
    try {
      const bytes = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8')
      return { bytes, contentType: m[1] }
    } catch {
      return null
    }
  }
  if (!source.file) return null
  const assetKey = source.file.startsWith('/') ? source.file : `/assets/${source.file}`
  const end = keyEnds.get(assetKey)
  if (end === undefined) return null
  try {
    return { bytes: brotliDecompressSync(binary.subarray(end)), contentType: contentTypeFor(assetKey) }
  } catch {
    return null
  }
}

// ── Extraction pass and cache ────────────────────────────────────────────────

interface Extracted {
  key: string
  presets: ProviderPresetItem[]
  icons: Map<string, CcSwitchIcon>
  iconList: ProviderIconItem[]
  usage: ProviderUsageConfig
  form: ProviderFormConfig
}

/** Bumped whenever the cached extract JSON gains a field. */
const CACHE_VERSION = 5

function parseFormOptions(value: unknown): ProviderFormOption[] | null {
  if (!Array.isArray(value)) return null
  const options: ProviderFormOption[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.value !== 'string' || typeof item.label !== 'string') return null
    options.push({ value: item.value, label: item.label })
  }
  return options
}

function parseFormConfig(value: unknown): ProviderFormConfig | null {
  if (!isRecord(value)) return null
  const apiFormats = parseFormOptions(value.apiFormats)
  const categories = parseFormOptions(value.categories)
  const authFields = parseFormOptions(value.authFields)
  if (apiFormats === null || categories === null || authFields === null) return null
  return { apiFormats, categories, authFields }
}

let cached: Extracted | null = null
let lastFailure: { key: string; at: number } | null = null

function ccSwitchExePath(): string {
  const override = process.env.CC_SWITCH_EXE?.trim()
  if (override) return override
  const local = process.env.LOCALAPPDATA?.trim() || join(homedir(), 'AppData', 'Local')
  return join(local, 'Programs', 'CC Switch', 'cc-switch.exe')
}

function extractFromExe(exePath: string, key: string): Extracted {
  const binary = readFileSync(exePath)
  const latin = binary.toString('latin1')
  const keyEnds = new Map<string, number>()
  let m: RegExpExecArray | null
  while ((m = ASSET_RE.exec(latin))) {
    if (!keyEnds.has(m[0])) keyEnds.set(m[0], m.index + m[0].length)
  }
  const jsAssets: JsAsset[] = []
  for (const [assetKey, end] of keyEnds) {
    if (!assetKey.endsWith('.js')) continue
    try {
      jsAssets.push({ key: assetKey, text: brotliDecompressSync(binary.subarray(end)).toString('utf8') })
    } catch {
      /* tolerate a non-brotli or corrupt asset entry */
    }
  }
  const programs = parsePrograms(jsAssets)
  const data = extractAstData(programs)
  const usage = extractUsageConfigFromChunks(programs)
  const icons = new Map<string, CcSwitchIcon>()
  for (const [name, svg] of data.inlineSvgIcons) {
    icons.set(name, { bytes: Buffer.from(svg, 'utf8'), contentType: 'image/svg+xml' })
  }
  for (const [name, source] of data.assetIcons) {
    if (icons.has(name)) continue
    const image = resolveAssetIcon(source, keyEnds, binary)
    if (image) icons.set(name, image)
  }
  const presets = mapCcSwitchPresets(data.presets)
  const canonical = new Map([...icons.keys()].map(name => [name.toLowerCase(), name]))
  const catalog = new Map<string, ProviderIconItem>()
  for (const [slug, meta] of data.iconMetadata) {
    const iconId = canonical.get(slug.toLowerCase())
    if (iconId === undefined) continue
    catalog.set(iconId, { ...meta, id: iconId })
  }
  for (const name of icons.keys()) {
    if (!catalog.has(name)) catalog.set(name, { id: name, name })
  }
  const iconList = [...catalog.values()].sort((a, b) => a.name.localeCompare(b.name))
  return { key, presets, icons, iconList, usage, form: extractFormConfig(programs, presets) }
}

/** Disk cache under the OS temp dir, keyed by the exe's mtime: decompressing
 *  and AST-parsing the 60 MB binary costs ~2s of blocking CPU on every app
 *  start; the extracted maps are immutable for one binary. */
function cachePath(exePath: string, key: string): string {
  const id = createHash('sha1').update(exePath).digest('hex').slice(0, 12)
  return join(tmpdir(), `lucky-cc-switch-${id}-${key.replace(/D/gu, '')}.json`)
}

function loadCachedExtract(exePath: string, key: string): Extracted | null {
  try {
    const raw = JSON.parse(readFileSync(cachePath(exePath, key), 'utf-8')) as {
      version?: number
      presets?: ProviderPresetItem[]
      iconList?: ProviderIconItem[]
      icons?: Array<{ name: string; contentType: string; base64: string }>
      usage?: ProviderUsageConfig
      form?: ProviderFormConfig
    }
    if (raw.version !== CACHE_VERSION) return null
    if (!Array.isArray(raw.presets) || !Array.isArray(raw.icons) || !isRecord(raw.usage)) return null
    const form = parseFormConfig(raw.form)
    if (form === null) return null
    const icons = new Map<string, CcSwitchIcon>()
    for (const icon of raw.icons) icons.set(icon.name, { bytes: Buffer.from(icon.base64, 'base64'), contentType: icon.contentType })
    return { key, presets: raw.presets, icons, iconList: raw.iconList ?? [], usage: raw.usage, form }
  } catch {
    return null
  }
}

function saveCachedExtract(exePath: string, extracted: Extracted): void {
  try {
    writeFileSync(cachePath(exePath, extracted.key), JSON.stringify({
      version: CACHE_VERSION,
      presets: extracted.presets,
      iconList: extracted.iconList,
      icons: [...extracted.icons].map(([name, icon]) => ({
        name,
        contentType: icon.contentType,
        base64: icon.bytes.toString('base64'),
      })),
      usage: extracted.usage,
      form: extracted.form,
    }))
  } catch {
    /* a cache write failure leaves the in-memory extract authoritative */
  }
}

function getExtracted(): Extracted | null {
  const exePath = ccSwitchExePath()
  let key: string
  try {
    key = String(statSync(exePath).mtimeMs)
  } catch {
    return null
  }
  if (cached?.key === key) return cached
  if (lastFailure?.key === key && Date.now() - lastFailure.at < FAIL_TTL_MS) return null
  const fromDisk = loadCachedExtract(exePath, key)
  if (fromDisk !== null) {
    cached = fromDisk
    lastFailure = null
    return cached
  }
  try {
    cached = extractFromExe(exePath, key)
    saveCachedExtract(exePath, cached)
    lastFailure = null
    return cached
  } catch {
    cached = null
    lastFailure = { key, at: Date.now() }
    return null
  }
}

/** Presets extracted from the installed cc-switch binary, or null when it is absent
 *  or unreadable. Cached by the exe mtime; failed reads retry after 30s. */
export function ccSwitchPresets(): ProviderPresetItem[] | null {
  return getExtracted()?.presets ?? null
}

/** One icon by slug from the cc-switch inline SVG map or its embedded asset files. */
export function ccSwitchIcon(slug: string): CcSwitchIcon | null {
  const icons = getExtracted()?.icons
  if (!icons) return null
  return icons.get(slug) ?? icons.get(slug.toLowerCase()) ?? null
}

/** Icons offered by the installed cc-switch app for its picker, with the
 *  app's own display names/keywords when its metadata map was extractable. */
export function ccSwitchIcons(): ProviderIconItem[] | null {
  return getExtracted()?.iconList ?? null
}

/** Usage-query configuration and display vocabulary extracted from the
 *  installed cc-switch app, or null when it is absent or unreadable. */
export function ccSwitchUsageConfig(): ProviderUsageConfig | null {
  return getExtracted()?.usage ?? null
}

/** Add-provider form vocabulary and labels extracted from the installed
 *  cc-switch app, or null when it is absent or unreadable. */
export function ccSwitchFormConfig(): ProviderFormConfig | null {
  return getExtracted()?.form ?? null
}

/** Run the extraction ahead of the first console call; failures stay contained
 *  in the retry window and degrade to empty catalogs. */
export function warmCcSwitch(): void {
  try {
    void ccSwitchPresets()
  } catch {
    /* extraction failure is recorded for the next call */
  }
}
