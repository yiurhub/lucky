import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'docs'

const zh = {
  'page.label': '插件开发',
  'panel.iframeTitle': '插件开发文档',
} as const

const en = {
  'page.label': 'Plugin Dev',
  'panel.iframeTitle': 'Plugin development docs',
} satisfies Record<keyof typeof zh, string>

registerMessages(NS, { zh, en })

export const t = bindMessages(NS)
