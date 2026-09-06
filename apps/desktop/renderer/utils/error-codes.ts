// Error classification for the chat stream. Add a new code by extending
// ERROR_CODES, adding a row to PATTERNS, and a row in error-titles.ts.

export const ERROR_CODES = {
  AUTH: 'auth',
  RATE_LIMIT: 'rate_limit',
  NETWORK: 'network',
  SERVER: 'server',
  TIMEOUT: 'timeout',
  UNKNOWN: 'unknown',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** Ordered list of (code → patterns). First match wins. Add new
 *  codes here; the classifier picks them up automatically. */
const PATTERNS: Array<{ code: ErrorCode; patterns: readonly RegExp[] }> = [
  { code: ERROR_CODES.AUTH, patterns: [/api[ _-]?key/i, /authentication/i, /unauthorized/i, /\b401\b/, /\b403\b/] },
  { code: ERROR_CODES.RATE_LIMIT, patterns: [/rate[ _-]?limit/i, /\b429\b/, /quota/i, /too many requests/i] },
  { code: ERROR_CODES.TIMEOUT, patterns: [/timeout/i, /timed[ _-]?out/i, /etimedout/i, /aborted/i] },
  { code: ERROR_CODES.NETWORK, patterns: [/network/i, /econnrefused/i, /econnreset/i, /enotfound/i, /fetch failed/i] },
  { code: ERROR_CODES.SERVER, patterns: [/\b5\d\d\b/, /internal server/i, /bad gateway/i, /service unavailable/i] },
];

/** Bucket a raw error message into a code. The message is anything
 *  thrown by the SSE consumer; the classifier only inspects text, so
 *  callers don't need to pre-parse. */
export function classifyErrorMessage(message: string): ErrorCode {
  for (const { code, patterns } of PATTERNS) {
    if (patterns.some((p) => p.test(message))) return code;
  }
  return ERROR_CODES.UNKNOWN;
}
