import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'primitives'

const zh = {
  'adaptive.loading': '加载中',
  'async.errorTitle': '加载失败',
  'async.retry': '重试',
  'async.loading': '加载中',
  'chip.remove': '移除 {value}',
  'input.clear': '清空',
  'input.hidePassword': '隐藏密码',
  'input.showPassword': '显示密码',
  'dropdown.searchPlaceholder': '搜索…',
  'dropdown.noMatch': '没有匹配「{filter}」',
  'dropdown.empty': '无可选项',
  'dropdown.removeTag': '移除 {tag}',
  'menu.empty': '菜单为空',
  'modal.confirm': '确认',
  'modal.close': '关闭',
  'nav.label': '导航',
  'search.clear': '清空搜索',
  'searchableSelect.empty': '没有可用项',
  'searchableSelect.searchPlaceholder': '搜索…',
  'searchableSelect.loading': '加载中',
  'searchableSelect.noMatch': '没有匹配「{filter}」',
  'tabs.label': '标签页',
  'titlebar.close': '关闭',
  'window.minimize': '最小化',
  'window.restore': '还原',
  'window.maximize': '最大化',
  'window.close': '关闭',
} as const

const en = {
  'adaptive.loading': 'Loading',
  'async.errorTitle': 'Failed to load',
  'async.retry': 'Retry',
  'async.loading': 'Loading',
  'chip.remove': 'Remove {value}',
  'input.clear': 'Clear',
  'input.hidePassword': 'Hide password',
  'input.showPassword': 'Show password',
  'dropdown.searchPlaceholder': 'Search…',
  'dropdown.noMatch': 'No matches for "{filter}"',
  'dropdown.empty': 'No options',
  'dropdown.removeTag': 'Remove {tag}',
  'menu.empty': 'Menu is empty',
  'modal.confirm': 'Confirm',
  'modal.close': 'Close',
  'nav.label': 'Navigation',
  'search.clear': 'Clear search',
  'searchableSelect.empty': 'No items available',
  'searchableSelect.searchPlaceholder': 'Search…',
  'searchableSelect.loading': 'Loading',
  'searchableSelect.noMatch': 'No matches for "{filter}"',
  'tabs.label': 'Tabs',
  'titlebar.close': 'Close',
  'window.minimize': 'Minimize',
  'window.restore': 'Restore',
  'window.maximize': 'Maximize',
  'window.close': 'Close',
} satisfies Record<keyof typeof zh, string>

registerMessages(NS, { zh, en })

export const t = bindMessages(NS)
