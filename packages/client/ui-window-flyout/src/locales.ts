import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'flyout'

const zh = {
  'unknown.label': '面板',
  'unknown.empty': '未知面板',
  'persona.label': '角色',
  'persona.empty': '暂无可用的 Live2D 角色',
  'tts.label': '语音',
  'tts.enabled': '启用语音',
  'tts.autoPlay': '自动播放',
  'tts.volume': '音量',
  'tts.speed': '语速',
  'models.label': '动作与表情',
  'models.empty': '模型没有动作或表情资源',
  'models.motions': '动作',
  'models.expressions': '表情',
  'models.stackTitle': '叠加表情：{name}',
  'models.stackAria': '叠加 {name}',
} as const

const en = {
  'unknown.label': 'Panel',
  'unknown.empty': 'Unknown panel',
  'persona.label': 'Persona',
  'persona.empty': 'No Live2D personas available',
  'tts.label': 'Voice',
  'tts.enabled': 'Enable voice',
  'tts.autoPlay': 'Auto-play',
  'tts.volume': 'Volume',
  'tts.speed': 'Speech rate',
  'models.label': 'Motions & expressions',
  'models.empty': 'The model has no motion or expression resources',
  'models.motions': 'Motions',
  'models.expressions': 'Expressions',
  'models.stackTitle': 'Stack expression: {name}',
  'models.stackAria': 'Stack {name}',
} satisfies Record<keyof typeof zh, string>

registerMessages(NS, { zh, en })

export const t = bindMessages(NS)
