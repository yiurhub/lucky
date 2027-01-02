import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'docs'

const zh = {
  'page.label': '插件开发',
  'panel.title': '插件开发文档',
  'panel.nav': '文档导航',
  'panel.loading': '正在加载文档…',
  'panel.error': '文档加载失败',
  'panel.retry': '重试',
  'panel.notFound': '没有找到这篇文档',
  'search.placeholder': '搜索文档',
  'search.empty': '没有匹配的文档',
} as const

const en = {
  'page.label': 'Plugin Dev',
  'panel.title': 'Plugin development docs',
  'panel.nav': 'Documentation navigation',
  'panel.loading': 'Loading documentation…',
  'panel.error': 'Failed to load documentation',
  'panel.retry': 'Retry',
  'panel.notFound': 'Document not found',
  'search.placeholder': 'Search documentation',
  'search.empty': 'No matching documents',
} satisfies Record<keyof typeof zh, string>

registerMessages(NS, { zh, en })

export const t = bindMessages(NS)
