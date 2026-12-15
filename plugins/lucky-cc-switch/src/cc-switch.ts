/** Preset and icon source backed by the installed cc-switch app binary.
 *  Tauri embeds its frontend as plaintext `/assets/...` keys followed by Brotli
 *  data; this module reads the exe once per mtime, decodes the JS chunks in memory
 *  to find the preset arrays and icon maps, then drops the raw buffer. Only
 *  whitelisted preset fields and icon bytes leave here — never a key or settingsConfig. */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import type { ProviderPresetItem } from '@lucky/providers/presets.js'

export interface CcSwitchIcon {
  bytes: Buffer
  contentType: string
}

type Literal = string | number | boolean | null | undefined | Literal[] | Record<string, unknown>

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

// ── Safe JS-literal parser (never eval/Function) ─────────────────────────────

type CallResolver = (name: string, args: readonly Literal[]) => Literal | undefined

class LiteralParser {
  i: number
  private readonly s: string
  private readonly calls?: CallResolver

  constructor(s: string, start: number, calls?: CallResolver) {
    this.s = s
    this.i = start
    this.calls = calls
  }

  ws(): void {
    const s = this.s
    while (this.i < s.length) {
      const c = s[this.i]
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
        this.i++
        continue
      }
      if (c === '/' && s[this.i + 1] === '/') {
        this.i += 2
        while (this.i < s.length && s[this.i] !== '\n') this.i++
        continue
      }
      if (c === '/' && s[this.i + 1] === '*') {
        const e = s.indexOf('*/', this.i + 2)
        if (e < 0) throw new Error('Unterminated comment')
        this.i = e + 2
        continue
      }
      break
    }
  }

  value(): Literal {
    this.ws()
    if (this.i >= this.s.length) throw new Error('Unexpected end of input')
    const c = this.s[this.i]
    if (c === '{') return this.object()
    if (c === '[') return this.array()
    if (c === '"' || c === "'") return this.string(c)
    if (c === '`') return this.template()
    if (c === '!') {
      this.i++
      this.ws()
      const b = this.s[this.i++]
      if (b === '0') return true
      if (b === '1') return false
      throw new Error('Unsupported unary expression')
    }
    if (c === '-' || c === '+' || c === '.' || (c >= '0' && c <= '9')) return this.number()
    if (/[A-Za-z_$]/.test(c)) return this.identifier()
    throw new Error(`Unexpected token ${c}`)
  }

  private number(): number {
    const m = /^[+-]?(?:0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(this.s.slice(this.i))
    if (!m) throw new Error('Bad number')
    this.i += m[0].length
    return Number(m[0])
  }

  private identifier(): Literal {
    const start = this.i
    while (this.i < this.s.length && /[A-Za-z0-9_$]/.test(this.s[this.i])) this.i++
    const word = this.s.slice(start, this.i)
    if (word === 'true') return true
    if (word === 'false') return false
    if (word === 'null') return null
    if (word === 'undefined') return undefined
    this.ws()
    if (this.s[this.i] !== '(') throw new Error(`Unsupported identifier ${word}`)
    const args: Literal[] = []
    this.i++
    this.ws()
    if (this.s[this.i] === ')') this.i++
    else {
      while (true) {
        args.push(this.value())
        this.ws()
        const next = this.s[this.i]
        if (next === ',') {
          this.i++
          this.ws()
          if (this.s[this.i] === ')') {
            this.i++
            break
          }
          continue
        }
        if (next === ')') {
          this.i++
          break
        }
        throw new Error('Expected comma or paren')
      }
    }
    const resolved = this.calls?.(word, args)
    if (resolved === undefined) throw new Error(`Unsupported call ${word}`)
    return resolved
  }

  private object(): Record<string, unknown> {
    const obj: Record<string, unknown> = {}
    this.i++
    this.ws()
    if (this.s[this.i] === '}') {
      this.i++
      return obj
    }
    while (true) {
      this.ws()
      const c = this.s[this.i]
      let key: string
      if (c === '"' || c === "'") key = this.string(c)
      else {
        const start = this.i
        while (this.i < this.s.length && /[A-Za-z0-9_$]/.test(this.s[this.i])) this.i++
        if (start === this.i) throw new Error('Bad object key')
        key = this.s.slice(start, this.i)
      }
      this.ws()
      if (this.s[this.i] !== ':') throw new Error('Expected colon')
      this.i++
      const val = this.value()
      Object.defineProperty(obj, key, { value: val, enumerable: true, writable: true, configurable: true })
      this.ws()
      const n = this.s[this.i]
      if (n === ',') {
        this.i++
        this.ws()
        if (this.s[this.i] === '}') {
          this.i++
          return obj
        }
        continue
      }
      if (n === '}') {
        this.i++
        return obj
      }
      throw new Error('Expected comma or brace')
    }
  }

  private array(): Literal[] {
    const arr: Literal[] = []
    this.i++
    this.ws()
    if (this.s[this.i] === ']') {
      this.i++
      return arr
    }
    while (true) {
      arr.push(this.value())
      this.ws()
      const n = this.s[this.i]
      if (n === ',') {
        this.i++
        this.ws()
        if (this.s[this.i] === ']') {
          this.i++
          return arr
        }
        continue
      }
      if (n === ']') {
        this.i++
        return arr
      }
      throw new Error('Expected comma or bracket')
    }
  }

  private escape(): string {
    if (this.i >= this.s.length) throw new Error('Bad escape')
    const n = this.s[this.i++]
    switch (n) {
      case 'n': return '\n'
      case 'r': return '\r'
      case 't': return '\t'
      case 'b': return '\b'
      case 'f': return '\f'
      case 'v': return '\v'
      case '0': return '\0'
      case 'x': {
        const hex = this.s.slice(this.i, this.i + 2)
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw new Error('Bad hex escape')
        this.i += 2
        return String.fromCharCode(parseInt(hex, 16))
      }
      case 'u': {
        if (this.s[this.i] === '{') {
          const end = this.s.indexOf('}', this.i)
          const hex = this.s.slice(this.i + 1, end)
          if (end < 0 || !/^[0-9a-fA-F]+$/.test(hex)) throw new Error('Bad unicode escape')
          this.i = end + 1
          return String.fromCodePoint(parseInt(hex, 16))
        }
        const hex = this.s.slice(this.i, this.i + 4)
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error('Bad unicode escape')
        this.i += 4
        return String.fromCharCode(parseInt(hex, 16))
      }
      case '\n': return ''
      case '\r':
        if (this.s[this.i] === '\n') this.i++
        return ''
      default: return n
    }
  }

  private string(quote: string): string {
    let out = ''
    this.i++
    while (this.i < this.s.length) {
      const c = this.s[this.i++]
      if (c === quote) return out
      if (c === '\\') out += this.escape()
      else out += c
    }
    throw new Error('Unterminated string')
  }

  private template(): string {
    let out = ''
    this.i++
    while (this.i < this.s.length) {
      const c = this.s[this.i++]
      if (c === '`') return out
      if (c === '\\') out += this.escape()
      else if (c === '$' && this.s[this.i] === '{') throw new Error('Template interpolation unsupported')
      else out += c
    }
    throw new Error('Unterminated template')
  }
}

function literalAt(text: string, start = 0, calls?: CallResolver): { value: Literal; end: number } {
  const p = new LiteralParser(text, start, calls)
  const value = p.value()
  return { value, end: p.i }
}

/** Parse one standalone JS literal (strings/escapes, numbers, booleans, `!0`/`!1`,
 *  null/undefined, arrays, objects, trailing commas). Throws on anything else. */
export function parseJsLiteral(text: string, start = 0): unknown {
  const { value, end } = literalAt(text, start)
  if (text.slice(end).trim() !== '') throw new Error('Unexpected trailing input')
  return value
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  return s || undefined
}

// ── Scanning helpers (skip strings/templates, balance brackets) ──────────────

function skipStringAt(s: string, i: number): number {
  const q = s[i]
  i++
  while (i < s.length) {
    const c = s[i++]
    if (c === '\\') i++
    else if (c === q) return i
  }
  return s.length
}

function skipTemplateAt(s: string, i: number): number {
  i++
  while (i < s.length) {
    const c = s[i++]
    if (c === '\\') i++
    else if (c === '`') return i
    else if (c === '$' && s[i] === '{') {
      i++
      let depth = 1
      while (i < s.length && depth > 0) {
        const ch = s[i]
        if (ch === '"' || ch === "'") {
          i = skipStringAt(s, i)
          continue
        }
        if (ch === '`') {
          i = skipTemplateAt(s, i)
          continue
        }
        if (ch === '{') depth++
        else if (ch === '}') depth--
        i++
      }
    }
  }
  return s.length
}

function matchGroupEnd(s: string, start: number): number {
  let depth = 0
  for (let i = start; i < s.length; i++) {
    const c = s[i]
    if (c === '"' || c === "'") {
      i = skipStringAt(s, i) - 1
      continue
    }
    if (c === '`') {
      i = skipTemplateAt(s, i) - 1
      continue
    }
    if (c === '/' && (s[i + 1] === '/' || s[i + 1] === '*')) {
      if (s[i + 1] === '/') {
        i = s.indexOf('\n', i)
        if (i < 0) return -1
      } else {
        i = s.indexOf('*/', i + 2)
        if (i < 0) return -1
        i++
      }
      continue
    }
    if ('{[('.includes(c)) depth++
    else if ('}])'.includes(c)) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function topLevelElements(s: string, start: number, end: number): Array<[number, number]> {
  const out: Array<[number, number]> = []
  let i = start + 1
  let elemStart = -1
  let depth = 0
  while (i < end) {
    const c = s[i]
    if (c === '"' || c === "'") {
      if (depth === 0 && elemStart < 0) elemStart = i
      i = skipStringAt(s, i)
      continue
    }
    if (c === '`') {
      if (depth === 0 && elemStart < 0) elemStart = i
      i = skipTemplateAt(s, i)
      continue
    }
    if ('{[('.includes(c)) {
      if (depth === 0 && elemStart < 0) elemStart = i
      depth++
      i++
      continue
    }
    if ('}])'.includes(c)) {
      depth--
      i++
      if (depth === 0 && elemStart >= 0) {
        out.push([elemStart, i])
        elemStart = -1
      }
      continue
    }
    if (c === ',' && depth === 0) {
      i++
      continue
    }
    if (depth === 0 && elemStart < 0 && c.trim() !== '') elemStart = i
    i++
  }
  return out
}

// ── Preset extraction and mapping ────────────────────────────────────────────

function modelCallResolver(helpers: ReadonlyMap<string, Literal>): CallResolver {
  return (name, args) => {
    if (args.length === 0) return helpers.get(name)
    // cc-switch's model constructor `y(catalogKey, { id, name, … })` — read
    // the literal options only; the app function body is never executed.
    if (args.length === 2 && typeof args[0] === 'string' && isRecord(args[1]) && typeof args[1].id === 'string') {
      return args[1]
    }
    return undefined
  }
}

function extractZeroArgHelpers(source: string): Map<string, Literal> {
  const helpers = new Map<string, Literal>()
  const re = /(?<![A-Za-z0-9_$])([A-Za-z_$][\w$]*)=\(\)=>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(source))) {
    let start = m.index + m[0].length
    while (source[start] === ' ' || source[start] === '\t' || source[start] === '\n' || source[start] === '\r') start++
    const first = source[start]
    if (first !== '[' && first !== '{') continue
    try {
      const { value, end } = literalAt(source, start, modelCallResolver(helpers))
      helpers.set(m[1], value)
      re.lastIndex = Math.max(re.lastIndex, end)
    } catch {
      /* not a literal helper */
    }
  }
  return helpers
}

/** Extract preset objects (`{name:…, settingsConfig:…}`) from one JS chunk, resolving
 *  literal zero-arg model helpers and model-constructor calls without evaluation.
 *  Individual entries using unsupported syntax are skipped. */
export function extractPresetsFromJs(source: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  const calls = modelCallResolver(source.includes('settingsConfig:') ? extractZeroArgHelpers(source) : new Map())
  const re = /\[\s*\{\s*name\s*:/g
  let m: RegExpExecArray | null
  while ((m = re.exec(source))) {
    const start = m.index
    const end = matchGroupEnd(source, start)
    if (end < 0) continue
    for (const [a, b] of topLevelElements(source, start, end)) {
      const text = source.slice(a, b).trim()
      if (!text.startsWith('{')) continue
      try {
        const { value, end: parsedEnd } = literalAt(text, 0, calls)
        if (text.slice(parsedEnd).trim() !== '') continue
        if (isRecord(value) && typeof value.name === 'string' && isRecord(value.settingsConfig)) out.push(value)
      } catch {
        /* tolerate unparsable entries */
      }
    }
    re.lastIndex = end + 1
  }
  return out
}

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
  const hint = str(p.apiFormat) ?? str(cfg.api)
  const api: ProviderPresetItem['api'] = hint
    ? hint.toLowerCase().includes('anthropic') ? 'anthropic' : 'openai_chat'
    : env && (str(env.ANTHROPIC_BASE_URL) || str(env.ANTHROPIC_AUTH_TOKEN)) ? 'anthropic' : 'openai_chat'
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

function extractInlineSvgIcons(texts: readonly string[]): Map<string, string> {
  const out = new Map<string, string>()
  const re = /\{\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[A-Za-z_$][\w$]*)\s*:\s*['"]<svg/g
  for (const text of texts) {
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      try {
        const { value, end } = literalAt(text, m.index)
        if (isRecord(value)) {
          for (const [key, val] of Object.entries(value)) {
            if (typeof val === 'string' && val.includes('<svg')) out.set(key, val)
          }
        }
        re.lastIndex = Math.max(re.lastIndex, end)
      } catch {
        /* not a plain svg map */
      }
    }
  }
  return out
}

interface AssetSource {
  file?: string
  dataUrl?: string
}

/** Resolve the slug → icon-asset map from the minified constants and object literal
 *  (`ident="…"+new URL("file",import.meta.url).href` / data URLs). */
function extractAssetIconSources(texts: readonly string[]): Map<string, AssetSource> {
  const consts = new Map<string, AssetSource>()
  for (const text of texts) {
    for (const m of text.matchAll(/([A-Za-z_$][\w$]*)\s*=\s*(?:""\s*\+\s*)?new URL\("([^"]+)",\s*import\.meta\.url\)\.href/g)) {
      consts.set(m[1], { file: m[2] })
    }
    for (const m of text.matchAll(/([A-Za-z_$][\w$]*)\s*=\s*"(data:image\/[^"]*)"/g)) {
      consts.set(m[1], { dataUrl: m[2] })
    }
  }
  const out = new Map<string, AssetSource>()
  if (!consts.size) return out
  for (const text of texts) {
    const re = /=\s*\{\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[A-Za-z_$][\w$-]*)\s*:\s*[A-Za-z_$][\w$]*/g
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      const brace = text.indexOf('{', m.index)
      const end = matchGroupEnd(text, brace)
      if (brace < 0 || end < 0) continue
      const body = text.slice(brace + 1, end)
      const entryRe = /(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([A-Za-z_$][\w$-]*))\s*:\s*([A-Za-z_$][\w$]*)/g
      let matched = 0
      for (const e of body.matchAll(entryRe)) {
        const source = consts.get(e[4])
        if (!source) continue
        let key: string
        try {
          if (e[1]) key = String(parseJsLiteral(`"${e[1]}"`))
          else if (e[2]) key = String(parseJsLiteral(`'${e[2]}'`))
          else key = e[3]
        } catch {
          continue
        }
        out.set(key, source)
        matched++
      }
      if (matched) re.lastIndex = end + 1
    }
  }
  return out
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
  const jsTexts: string[] = []
  for (const [assetKey, end] of keyEnds) {
    if (!assetKey.endsWith('.js')) continue
    try {
      jsTexts.push(brotliDecompressSync(binary.subarray(end)).toString('utf8'))
    } catch {
      /* tolerate a non-brotli or corrupt asset entry */
    }
  }
  const rawPresets = jsTexts.flatMap(extractPresetsFromJs)
  const icons = new Map<string, CcSwitchIcon>()
  for (const [name, svg] of extractInlineSvgIcons(jsTexts)) {
    icons.set(name, { bytes: Buffer.from(svg, 'utf8'), contentType: 'image/svg+xml' })
  }
  for (const [name, source] of extractAssetIconSources(jsTexts)) {
    if (icons.has(name)) continue
    const image = resolveAssetIcon(source, keyEnds, binary)
    if (image) icons.set(name, image)
  }
  const presets = mapCcSwitchPresets(rawPresets)
  return { key, presets, icons }
}

function getExtracted(): Extracted | null {
  const exePath = ccSwitchExePath()
  let key: string
  try {
    if (!existsSync(exePath)) return null
    key = String(statSync(exePath).mtimeMs)
  } catch {
    return null
  }
  if (cached?.key === key) return cached
  if (lastFailure?.key === key && Date.now() - lastFailure.at < FAIL_TTL_MS) return null
  try {
    cached = extractFromExe(exePath, key)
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
