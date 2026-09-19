// Adding a new locale = clone the table; adding a new code = add a
// row here (TypeScript will flag missing entries).

import { ERROR_CODES, type ErrorCode } from './error-codes'

export interface ErrorCopy {
  /** Toast headline. */
  title: string
  /** How long the toast stays on screen. */
  durationMs: number
  /** Label of the action button. */
  actionLabel: string
}

const COPY: Record<ErrorCode, ErrorCopy> = {
  [ERROR_CODES.AUTH]: { title: 'API 认证失败', durationMs: 9000, actionLabel: '打开设置' },
  [ERROR_CODES.RATE_LIMIT]: { title: '请求过于频繁', durationMs: 6000, actionLabel: '重试' },
  [ERROR_CODES.NETWORK]: { title: '网络异常', durationMs: 6000, actionLabel: '重试' },
  [ERROR_CODES.SERVER]: { title: '后端服务错误', durationMs: 6000, actionLabel: '重试' },
  [ERROR_CODES.TIMEOUT]: { title: '请求超时', durationMs: 6000, actionLabel: '重试' },
  [ERROR_CODES.UNKNOWN]: { title: '对话错误', durationMs: 6000, actionLabel: '重试' },
}

export function getErrorCopy(code: ErrorCode): ErrorCopy {
  return Object.hasOwn(COPY, code) ? COPY[code] : COPY[ERROR_CODES.UNKNOWN]
}
