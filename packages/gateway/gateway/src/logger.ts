/** Plugin-local logger with an in-memory ring — gateway platform logs feed
 *  the visualization page's log viewer (no file sink; the ring is the log).
 *  Pino-style call shapes: log.info(msg) / log.info({...}, msg).
 *
 *  Every entry also goes through the canonical logger, so gateway activity
 *  lands in `~/.lucky/logs/process.log` beside the rest of the process, and the
 *  console line carries the shared format's `[scope] LEVEL text`. */

import canonicalLog from '@lucky/util-core/logger.js'

export interface GatewayLogEntry {
  ts: number
  scope: string
  level: 'info' | 'warn' | 'error' | 'debug'
  text: string
}

const RING_CAP = 400
const ring: GatewayLogEntry[] = []

/** One process-wide activity listener (the agent integration's push bridge).
 *  Every ring write and every config save calls it; the listener coalesces. */
let activityListener: (() => void) | undefined

export function setGatewayActivityListener(listener: (() => void) | undefined): void {
  activityListener = listener
}

export function notifyGatewayActivity(): void {
  activityListener?.()
}

/** One canonical logger per scope, kept: the gateway logs per platform message
 *  and a pino instance is not free to build. */
const sinks = new Map<string, ReturnType<typeof canonicalLog>>()
function sinkOf(scope: string): ReturnType<typeof canonicalLog> {
  let sink = sinks.get(scope)
  if (!sink) {
    sink = canonicalLog(scope)
    sinks.set(scope, sink)
  }
  return sink
}

/** A log argument as text — an object renders as JSON, so nothing ever logs
 *  `[object Object]`. */
function textOf(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v)
  return JSON.stringify(v)
}

/** The shared line (`@lucky/contracts/log.ts`): scope first, the level in one
 *  token, `-` where there is no text. The ring keeps no structured fields, so
 *  one rides the text after the message. */
function lineOf(scope: string, level: GatewayLogEntry['level'], text: string): string {
  return `[${scope}] ${level.toUpperCase()} ${text || '-'}`
}

function push(scope: string, level: GatewayLogEntry['level'], obj: unknown, msg?: unknown): void {
  const text =
    msg === undefined ? textOf(obj) : `${textOf(msg)} ${textOf(obj)}`.trim()
  ring.push({ ts: Date.now(), scope, level, text })
  if (ring.length > RING_CAP) ring.splice(0, ring.length - RING_CAP)
  const line = lineOf(scope, level, text)
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else if (level === 'debug') console.debug(line)
  else console.log(line)
  // The file destination keeps the structured half structured.
  const sink = sinkOf(scope)
  if (msg === undefined) sink[level](obj)
  else sink[level](obj, textOf(msg))
  notifyGatewayActivity()
}

export function gatewayLogs(max?: number): GatewayLogEntry[] {
  return max === undefined ? ring.slice() : ring.slice(-max)
}

type LogFn = (obj: unknown, msg?: string) => void

export interface RingLogger {
  info: LogFn
  warn: LogFn
  error: LogFn
  debug: LogFn
}

export default function logger(scope: string): RingLogger {
  return {
    info: (obj, msg) => { push(scope, 'info', obj, msg) },
    warn: (obj, msg) => { push(scope, 'warn', obj, msg) },
    error: (obj, msg) => { push(scope, 'error', obj, msg) },
    debug: (obj, msg) => { push(scope, 'debug', obj, msg) },
  }
}
