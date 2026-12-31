import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'chat'

const zh = {
  'bubble.thinking': '正在思考',
  'think.title': '思考',
  'unknownCard.label': '未知卡片：{name}',
  'trigger.voice': '语音',
  'input.placeholderListening': '正在聆听…',
  'input.placeholderAskPending': '请先回答提问…',
  'input.placeholderSending': '继续输入…',
  'input.placeholder': '输入消息…',
  'input.stopGenerating': '停止生成',
  'gu.actionCardAria': '操作卡片',
  'gu.infoCardAria': '信息卡片',
  'gu.ok': '知道了',
} as const

const en = {
  'bubble.thinking': 'Thinking',
  'think.title': 'Think',
  'unknownCard.label': 'Unknown card: {name}',
  'trigger.voice': 'Voice',
  'input.placeholderListening': 'Listening…',
  'input.placeholderAskPending': 'Please answer the question first…',
  'input.placeholderSending': 'Type to continue…',
  'input.placeholder': 'Type a message…',
  'input.stopGenerating': 'Stop generating',
  'gu.actionCardAria': 'Action card',
  'gu.infoCardAria': 'Info card',
  'gu.ok': 'OK',
} satisfies Record<keyof typeof zh, string>

registerMessages(NS, { zh, en })

export const t = bindMessages(NS)
