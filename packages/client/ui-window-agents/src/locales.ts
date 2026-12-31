import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'agents'

const zh = {
  'tray.agents': '智能体',
  'starting': '正在启动 Lucky Agents（deepseek-harness）',
} as const

const en = {
  'tray.agents': 'Agents',
  'starting': 'Starting Lucky Agents (deepseek-harness)',
} satisfies Record<keyof typeof zh, string>

registerMessages(NS, { zh, en })

export const t = bindMessages(NS)
