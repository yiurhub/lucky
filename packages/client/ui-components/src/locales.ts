import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'ui-components'

const zh = {
  'action.menu': '功能菜单',
  'action.moreMenu': '更多功能',
  'action.more': '更多',
  'formModal.save': '保存',
  'formModal.saved': '已保存',
  'formModal.retry': '重试',
  'formModal.close': '关闭',
  'formModal.prev': '上一步',
  'formModal.next': '下一步',
  'formModal.saving': '{hint}中',
  'formModal.failed': '{hint}未成：{error}',
  'formModal.failedRetry': '{hint}未成，请重试',
  'heartbeat.probing': '正在检测后端',
  'heartbeat.live': '后端在线',
  'heartbeat.degraded': '后端已起但未就绪',
  'heartbeat.offline': '后端离线',
  'iconPicker.placeholder': '搜索图标 — 来自本机 cc-switch 图标库',
  'iconPicker.searchAria': '搜索图标',
  'iconPicker.loading': '正在读取本机 cc-switch 图标',
  'iconPicker.empty': '未检测到本机 cc-switch 图标库',
  'iconPicker.listAria': '选择图标',
  'iconPicker.noMatch': '未找到匹配的图标',
  'toast.collapse': '收起',
  'toast.expand': '展开',
  'toast.retry': '重试',
  'diff.unknownFile': '未知文件',
} as const

const en = {
  'action.menu': 'Function menu',
  'action.moreMenu': 'More actions',
  'action.more': 'More',
  'formModal.save': 'Save',
  'formModal.saved': 'Saved',
  'formModal.retry': 'Retry',
  'formModal.close': 'Close',
  'formModal.prev': 'Previous',
  'formModal.next': 'Next',
  'formModal.saving': '{hint} in progress',
  'formModal.failed': '{hint} failed: {error}',
  'formModal.failedRetry': '{hint} failed, please retry',
  'heartbeat.probing': 'Checking backend',
  'heartbeat.live': 'Backend online',
  'heartbeat.degraded': 'Backend up but not ready',
  'heartbeat.offline': 'Backend offline',
  'iconPicker.placeholder': 'Search icons — from the local cc-switch icon library',
  'iconPicker.searchAria': 'Search icons',
  'iconPicker.loading': 'Loading local cc-switch icons',
  'iconPicker.empty': 'No local cc-switch icon library detected',
  'iconPicker.listAria': 'Choose icon',
  'iconPicker.noMatch': 'No matching icons',
  'toast.collapse': 'Collapse',
  'toast.expand': 'Expand',
  'toast.retry': 'Retry',
  'diff.unknownFile': 'Unknown file',
} satisfies Record<keyof typeof zh, string>

registerMessages(NS, { zh, en })

export const t = bindMessages(NS)
