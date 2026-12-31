import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'live2d-stage'

const zh = {
  'error.modelNotFound': '未在 ~/.lucky/live2d/{id}/ 下找到可加载的 model 文件',
  'error.loadFailed': '模型加载失败',
  'loading': '正在加载模型',
} as const

const en = {
  'error.modelNotFound': 'No loadable model file found under ~/.lucky/live2d/{id}/',
  'error.loadFailed': 'Failed to load model',
  'loading': 'Loading model',
} satisfies Record<keyof typeof zh, string>

registerMessages(NS, { zh, en })

export const t = bindMessages(NS)
