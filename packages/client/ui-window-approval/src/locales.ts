import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'approval'

const zh = {
  'diff.preview': '变更预览',
  'code.collapse': '收起',
  'code.showAll': '显示全部 {count} 行',
  'rows.more': '… 共 {count} 项',
  'title': '审批',
  'aside.pending': '等待决策',
  'aside.idle': '空闲',
  'sandbox': '沙箱',
  'preset': '审批 preset',
  'args': '参数',
  'deny': '拒绝',
  'allowOnce': '允许一次',
  'allowAlways': '允许始终',
  'waiting': '等待审批请求',
} as const

const en = {
  'diff.preview': 'Preview changes',
  'code.collapse': 'Collapse',
  'code.showAll': 'Show all {count} lines',
  'rows.more': '… {count} items total',
  'title': 'Approval',
  'aside.pending': 'Awaiting decision',
  'aside.idle': 'Idle',
  'sandbox': 'Sandbox',
  'preset': 'Approval preset',
  'args': 'Arguments',
  'deny': 'Deny',
  'allowOnce': 'Allow once',
  'allowAlways': 'Allow always',
  'waiting': 'Waiting for approval request',
} satisfies Record<keyof typeof zh, string>

registerMessages(NS, { zh, en })

export const t = bindMessages(NS)
