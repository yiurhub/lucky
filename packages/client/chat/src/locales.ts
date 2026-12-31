import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'chat'

const zh = {
  'bubble.thinking': '正在思考',
  'unknownCard.label': '未知卡片：{name}',
  'trigger.voice': '语音',
  'input.placeholderListening': '正在聆听…',
  'input.placeholderAskPending': '请先回答提问…',
  'input.placeholderSending': '继续输入…',
  'input.placeholder': '输入消息…',
  'input.stopGenerating': '停止生成',
} as const

const en = {
  'bubble.thinking': 'Thinking',
  'unknownCard.label': 'Unknown card: {name}',
  'trigger.voice': 'Voice',
  'input.placeholderListening': 'Listening…',
  'input.placeholderAskPending': 'Please answer the question first…',
  'input.placeholderSending': 'Type to continue…',
  'input.placeholder': 'Type a message…',
  'input.stopGenerating': 'Stop generating',
} satisfies Record<keyof typeof zh, string>

registerMessages(NS, { zh, en })

export const t = bindMessages(NS)
