import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'pet'

const zh = {
  'tray.hidePet': '隐藏角色',
  'tray.showPet': '显示角色',
  'tray.exit': '退出',
  'menu.agents': '智能体',
  'menu.console': '控制台',
  'menu.exit': '退出',
  'menu.live2dModels': '动作 / 表情',
  'menu.undoStack': '撤销上一个叠加',
  'menu.resetStack': '重置叠加回默认',
  'menu.personaFallback': '角色',
  'menu.voice': '语音',
  'menu.pin': '置顶',
  'stage.initFailed': '初始化失败',
  'stage.initFailedHint': '检查 ~/.lucky/characters/ 与 $DSH_HOME 中的会话存储',
  'stage.loadingPersona': '正在加载角色',
  'voice.downloading': '正在下载离线语音模型（约 42MB，仅需一次） {pct}%',
  'voice.extracting': '正在解压模型',
  'voice.ready': '语音模型已就绪 ✓',
  'voice.failed': '语音模型失败：{error}',
  'common.unknownError': '未知错误',
  'persona.switchFailed': '切换角色失败: {error}',
} as const

const en = {
  'tray.hidePet': 'Hide character',
  'tray.showPet': 'Show character',
  'tray.exit': 'Quit',
  'menu.agents': 'Agents',
  'menu.console': 'Console',
  'menu.exit': 'Quit',
  'menu.live2dModels': 'Motions / Expressions',
  'menu.undoStack': 'Undo last stacked expression',
  'menu.resetStack': 'Reset expression stack',
  'menu.personaFallback': 'Persona',
  'menu.voice': 'Voice',
  'menu.pin': 'Always on top',
  'stage.initFailed': 'Initialization failed',
  'stage.initFailedHint': 'Check ~/.lucky/characters/ and the session store in $DSH_HOME',
  'stage.loadingPersona': 'Loading persona',
  'voice.downloading': 'Downloading offline speech model (about 42 MB, one time only) {pct}%',
  'voice.extracting': 'Extracting model',
  'voice.ready': 'Speech model ready ✓',
  'voice.failed': 'Speech model failed: {error}',
  'common.unknownError': 'Unknown error',
  'persona.switchFailed': 'Failed to switch persona: {error}',
} satisfies Record<keyof typeof zh, string>

registerMessages(NS, { zh, en })

export const t = bindMessages(NS)
