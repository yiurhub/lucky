import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'runtime'

const zh = {
  'error.llm': 'LLM 错误',
  'error.remoteCall': '远程调用失败',
  'error.auth.title': 'API 认证失败',
  'error.rateLimit.title': '请求过于频繁',
  'error.network.title': '网络异常',
  'error.server.title': '后端服务错误',
  'error.timeout.title': '请求超时',
  'error.unknown.title': '对话错误',
  'error.action.openSettings': '打开设置',
  'error.action.retry': '重试',
  'hotkey.unset': '未设置',
  'hotkey.pressAnyKey': '按任意键…',
  'compaction.withCount': '上下文已压缩 {before}→{after} 条',
  'compaction.done': '上下文已压缩',
  'compaction.progress': '{head} — 正在压缩',
  'compaction.summary': '{head}：{summary}',
  'init.timeout': '初始化超时：persona 未在 {seconds}s 内加载（详见日志）',
  'tool.running': '执行中',
  'tool.done': '完成',
  'voice.startFailed': '语音识别启动失败：{msg}',
  'voice.micFailed': '无法开启麦克风：{msg}',
} as const

const en = {
  'error.llm': 'LLM error',
  'error.remoteCall': 'Remote call failed',
  'error.auth.title': 'API authentication failed',
  'error.rateLimit.title': 'Too many requests',
  'error.network.title': 'Network error',
  'error.server.title': 'Backend service error',
  'error.timeout.title': 'Request timed out',
  'error.unknown.title': 'Conversation error',
  'error.action.openSettings': 'Open settings',
  'error.action.retry': 'Retry',
  'hotkey.unset': 'Not set',
  'hotkey.pressAnyKey': 'Press any key…',
  'compaction.withCount': 'Context compacted {before}→{after} messages',
  'compaction.done': 'Context compacted',
  'compaction.progress': '{head} — Compacting',
  'compaction.summary': '{head}: {summary}',
  'init.timeout': 'Initialization timed out: persona did not load within {seconds}s (see logs)',
  'tool.running': 'Running',
  'tool.done': 'Done',
  'voice.startFailed': 'Voice recognition failed to start: {msg}',
  'voice.micFailed': 'Could not open microphone: {msg}',
} satisfies Record<keyof typeof zh, string>

registerMessages(NS, { zh, en })

export const t = bindMessages(NS)
