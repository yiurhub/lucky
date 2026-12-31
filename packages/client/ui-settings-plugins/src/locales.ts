import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'plugins'

const zh = {
  'page.label': '插件',
  'search.menu': '搜索插件',
  'search.menuDescription': '在 npm 搜索 lucky-agent 插件',
  'search.title': '搜索插件',
  'search.description': '在 npm 搜索带 lucky-agent 标签的插件，选中后交给 dsh 的安装流程检查并安装。',
  'search.placeholder': '搜索 npm 上的 lucky-agent 插件',
  'search.aria': '搜索插件',
  'search.action': '搜索',
  'search.noResults': '没有找到带 lucky-agent 的包。',
  'search.failed': '搜索失败',
  'search.install': '安装',
  'common.close': '关闭',
} as const

const en = {
  'page.label': 'Plugins',
  'search.menu': 'Search plugins',
  'search.menuDescription': 'Search npm for lucky-agent plugins',
  'search.title': 'Search plugins',
  'search.description': 'Search npm for packages tagged lucky-agent; the chosen one goes through dsh’s install flow.',
  'search.placeholder': 'Search npm for lucky-agent plugins',
  'search.aria': 'Search plugins',
  'search.action': 'Search',
  'search.noResults': 'No lucky-agent packages found.',
  'search.failed': 'Search failed',
  'search.install': 'Install',
  'common.close': 'Close',
} as const

export const t = bindMessages(NS)

registerMessages(NS, { zh, en })
