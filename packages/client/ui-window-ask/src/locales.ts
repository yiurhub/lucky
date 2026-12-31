import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'ask'

const zh = {
  'title.idle': 'Q. № 000',
  'aside.pending': '等待回复',
  'aside.idle': '空闲',
  'waiting': '等待提问',
  'tab.submit': '递交',
  'recommended': '推荐',
  'customAnswerMulti': '自定义回答（可多选）',
  'customAnswer': '自定义回答',
  'customPlaceholder': '在此书写您的答复…',
  'customPlaceholderMulti': '可填写多个答复…',
  'multiHint': '可多选 · Enter 切换',
  'review.title': '回顾您的答复',
  'summary.separator': '：',
  'footer.submitAll': '递交全部',
  'footer.next': '下一题',
  'footer.submit': '递交',
  'footer.unanswered': '尚有未答',
} as const

const en = {
  'title.idle': 'Q. № 000',
  'aside.pending': 'Awaiting reply',
  'aside.idle': 'Idle',
  'waiting': 'Awaiting question',
  'tab.submit': 'Submit',
  'recommended': 'Recommended',
  'customAnswerMulti': 'Custom answer (multi-select)',
  'customAnswer': 'Custom answer',
  'customPlaceholder': 'Type something',
  'customPlaceholderMulti': 'Type something.',
  'multiHint': 'Multi-select · Enter to toggle',
  'review.title': 'Review your answers',
  'summary.separator': ': ',
  'footer.submitAll': 'Submit all',
  'footer.next': 'Next question',
  'footer.submit': 'Submit',
  'footer.unanswered': 'Unanswered',
} satisfies Record<keyof typeof zh, string>

registerMessages(NS, { zh, en })

export const t = bindMessages(NS)
