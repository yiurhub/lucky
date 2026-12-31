import { errorMessage } from '@lucky/util-core/errors.js'
import { renderTemplate, type TemplateVars } from '@lucky/util-core/template.js'
/** Usage-script executor — port of cc-switch's `usage_script.rs`. The script
 *  never does I/O: it evaluates to `{request, extractor}`, the host sends the
 *  request and hands the response back to the extractor. Each eval runs in a
 *  worker thread so a runaway script costs one worker, not the server; inside
 *  it `node:vm` supplies the completion-value semantics quickjs's `eval` has
 *  (a bare `({...})` expression evaluates to the object) and interrupts
 *  synchronous loops, with the parent's terminate as the backstop. */
import { Worker } from 'node:worker_threads'

/** Request the script asks the host to send. */
export interface UsageRequest {
  url: string
  method: string
  headers?: Record<string, string>
  /** Already-serialised body, as cc-switch models it. */
  body?: string
}

/** Values substituted into the script's `{{...}}` placeholders before it runs. */
export interface UsageVars {
  apiKey?: string | undefined
  baseUrl?: string | undefined
  accessToken?: string | undefined
  userId?: string | undefined
}

/** cc-switch clamps the request timeout to this window. */
const MIN_TIMEOUT_SECS = 2
const MAX_TIMEOUT_SECS = 30
/** Script CPU budget, matching cc-switch's quickjs interrupt deadline. */
const SCRIPT_TIMEOUT_MS = 5_000

/** Substitutes the template variables through the shared template engine.
 *  Done host-side so the placeholders never appear in a script that could
 *  exfiltrate them elsewhere; missing credentials render empty, optional
 *  access token/user id stay literal when unset. */
export function buildScriptWithVars(code: string, vars: UsageVars): string {
  const values: TemplateVars = {
    apiKey: vars.apiKey ?? '',
    baseUrl: vars.baseUrl ?? '',
  }
  if (vars.accessToken !== undefined) values.accessToken = vars.accessToken
  if (vars.userId !== undefined) values.userId = vars.userId
  return renderTemplate(code, values, { missing: 'leave' })
}

/** localhost / loopback v4 / loopback v6 — the hosts exempt from the HTTPS
 *  rule so a local mock endpoint stays usable. */
export function isLoopbackHost(url: URL): boolean {
  if (url.hostname.toLowerCase() === 'localhost') return true
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return host.startsWith('127.')
  return host === '::1'
}

/** The provider's own base URL must be HTTPS (loopback exempt). Skipped for
 *  freeform templates, which are allowed to hardcode their own URL. */
export function validateBaseUrl(baseUrl: string): void {
  if (!baseUrl) throw new Error('base_url 不能为空')
  let parsed: URL
  try {
    parsed = new URL(baseUrl)
  } catch {
    throw new Error(`无效的 base_url: ${baseUrl}`)
  }
  if (parsed.protocol !== 'https:' && !isLoopbackHost(parsed)) {
    throw new Error('base_url 必须使用 HTTPS 协议（localhost 除外）')
  }
  if (!parsed.hostname) throw new Error('base_url 必须包含有效的主机名')
}

export function shouldValidateBaseUrl(baseUrl: string, allowArbitraryUrl: boolean): boolean {
  return baseUrl !== '' && !allowArbitraryUrl
}

/** The URL the script asked for must be HTTPS (loopback exempt) and share the
 *  base URL's host and port — the SSRF guard. Freeform templates opt out of
 *  both, since the point of picking that template is an arbitrary endpoint. */
export function validateRequestUrl(requestUrl: string, baseUrl: string, allowArbitraryUrl: boolean): void {
  let request: URL
  try {
    request = new URL(requestUrl)
  } catch {
    throw new Error(`无效的请求 URL: ${requestUrl}`)
  }
  if (!allowArbitraryUrl && request.protocol !== 'https:' && !isLoopbackHost(request)) {
    throw new Error('请求 URL 必须使用 HTTPS 协议（localhost 除外）')
  }
  if (baseUrl === '' || allowArbitraryUrl) return

  const base = new URL(baseUrl)
  if (request.hostname !== base.hostname) {
    throw new Error(`请求域名 ${request.hostname} 与 base_url 域名 ${base.hostname} 不匹配（必须是同源请求）`)
  }
  const requestPort = request.port || (request.protocol === 'https:' ? '443' : '80')
  const basePort = base.port || (base.protocol === 'https:' ? '443' : '80')
  if (requestPort !== basePort) {
    throw new Error(`请求端口 ${requestPort} 必须与 base_url 端口 ${basePort} 匹配`)
  }
}

/** One `UsageData` object's field types. Every field is optional; only the
 *  types are checked, exactly as cc-switch does. */
function validateSingleUsage(value: unknown): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('脚本必须返回对象或对象数组')
  }
  const row = value as Record<string, unknown>
  const expect = (key: string, ok: (v: unknown) => boolean, type: string): void => {
    const v = row[key]
    if (key in row && v !== null && v !== undefined && !ok(v)) throw new Error(`${key} 必须是${type}或 null`)
  }
  expect('isValid', v => typeof v === 'boolean', '布尔值')
  expect('invalidMessage', v => typeof v === 'string', '字符串')
  expect('remaining', v => typeof v === 'number', '数字')
  expect('unit', v => typeof v === 'string', '字符串')
  expect('total', v => typeof v === 'number', '数字')
  expect('used', v => typeof v === 'number', '数字')
  expect('planName', v => typeof v === 'string', '字符串')
  expect('extra', v => typeof v === 'string', '字符串')
}

/** Accepts a single object or a non-empty array of them. */
export function validateUsageResult(result: unknown): void {
  if (Array.isArray(result)) {
    if (result.length === 0) throw new Error('脚本返回的数组不能为空')
    result.forEach((item, i) => {
      try {
        validateSingleUsage(item)
      } catch (e) {
        throw new Error(`数组索引[${i}]验证失败: ${e instanceof Error ? errorMessage(e) : String(e)}`, { cause: e })
      }
    })
    return
  }
  validateSingleUsage(result)
}

/** Worker body. Kept as a string so the executor stays one file with no build
 *  artefact to ship alongside it. */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');
try {
  const context = vm.createContext(Object.create(null));
  const script = new vm.Script(workerData.code, { filename: 'usage-script.js' });
  const config = script.runInContext(context, { timeout: workerData.timeoutMs });
  if (workerData.phase === 'response') {
    const extractor = config && config.extractor;
    if (typeof extractor !== 'function') throw new Error('缺少 extractor 函数');
    parentPort.postMessage({ ok: true, value: extractor(workerData.response) });
  } else {
    parentPort.postMessage({ ok: true, value: (config && config.request) || null });
  }
} catch (e) {
  parentPort.postMessage({ ok: false, error: e && e.message ? String(e.message) : String(e) });
}
`

interface WorkerInput {
  code: string
  timeoutMs: number
  phase: 'request' | 'response'
  response?: unknown
}

/** One eval in its own worker. */
function runInWorker(input: WorkerInput): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: input })
    let settled = false
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate()
      fn()
    }
    // A little past the in-context budget: vm's own timeout fires first for a
    // synchronous loop, this catches anything it cannot.
    const timer = setTimeout(
      () => { finish(() => { reject(new Error('脚本执行超时')) }) },
      input.timeoutMs + 500,
    )
    worker.once('message', (msg: { ok: boolean; value?: unknown; error?: string }) => {
      finish(() => {
        if (msg.ok) resolve(msg.value)
        else reject(new Error(msg.error ?? '脚本执行失败'))
      }) },
    )
    worker.once('error', (e) => { finish(() => { reject(e) }) })
    worker.once('exit', (code) => { finish(() => { reject(new Error(`脚本运行时退出 (code ${code})`)) }) })
  })
}

/** A transport failure while sending the request or reading its body. cc-switch
 *  keys these off their error variant and re-throws them so the client can
 *  retry and keep its last good value; every other failure is a deterministic
 *  one that belongs on screen. */
export class UsageTransientError extends Error {}

/** Send the script's request. Non-2xx is an error carrying a short body
 *  preview, so the failure is visible instead of an empty result. */
async function sendRequest(config: UsageRequest, timeoutSecs: number, signal?: AbortSignal): Promise<string> {
  const method = config.method.toUpperCase()
  if (!/^[A-Z]+$/.test(method)) throw new Error(`不支持的 HTTP 方法: ${config.method}`)
  const timeout = Math.min(Math.max(timeoutSecs, MIN_TIMEOUT_SECS), MAX_TIMEOUT_SECS) * 1000
  const composed = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout)
  let res: Response
  let text: string
  try {
    res = await fetch(config.url, {
      method,
      headers: config.headers ?? {},
      ...(config.body === undefined ? {} : { body: config.body }),
      signal: composed,
    })
    text = await res.text()
  } catch (e) {
    throw new UsageTransientError(`请求失败: ${e instanceof Error ? errorMessage(e) : String(e)}`, { cause: e })
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} : ${text.slice(0, 200)}`)
  return text
}

/** Run one usage script end to end: evaluate, validate, send, extract, validate.
 *  Returns the raw script result — the caller maps it into usage rows. */
export async function executeUsageScript(
  code: string,
  vars: UsageVars,
  timeoutSecs: number,
  allowArbitraryUrl: boolean,
  signal?: AbortSignal,
): Promise<unknown> {
  const withVars = buildScriptWithVars(code, vars)

  if (shouldValidateBaseUrl(vars.baseUrl ?? '', allowArbitraryUrl)) validateBaseUrl(vars.baseUrl ?? '')

  const request = (await runInWorker({
    code: withVars,
    timeoutMs: SCRIPT_TIMEOUT_MS,
    phase: 'request',
  })) as UsageRequest | null
  if (!request || typeof request.url !== 'string') throw new Error('缺少 request 配置')

  validateRequestUrl(request.url, vars.baseUrl ?? '', allowArbitraryUrl)
  const response = await sendRequest(request, timeoutSecs, signal)

  let parsed: unknown
  try {
    parsed = JSON.parse(response)
  } catch (e) {
    throw new Error(`解析响应 JSON 失败: ${e instanceof Error ? errorMessage(e) : String(e)}`, { cause: e })
  }

  const result = await runInWorker({
    code: withVars,
    timeoutMs: SCRIPT_TIMEOUT_MS,
    phase: 'response',
    response: parsed,
  })
  validateUsageResult(result)
  return result
}
