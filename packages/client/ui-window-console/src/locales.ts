import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'console'

const zh = {
  'tray.console': '控制台',
  'fallback.aria': '加载{label}面板',
  'loading': '加载中',
  'panel.error': '面板「{label}」加载失败',
  'panel.retry': '重试',
  'home.title': '通用 · 角色: {persona} · 会话: {session}',
  'home.expandSidebar': '展开侧边栏',
  'home.general': '通用',
  'live2d.missingModel': '该角色未找到 Live2D 模型',
  'home.session': '会话 {session}',
  'sidebar.collapse': '收起侧边栏',
  'nav.settings': '设置',
  'nav.plugins': '插件',
  'connection.disconnected': '连接异常，刷新重试',
  'connection.connecting': '重新连接中',
  'connection.recovered': '连接成功',
  'connection.reconnectAction': '连接异常，点击立即重连',
  'connection.restartAction': '连接中断，正在重试，点击立即重连',
} as const

const en = {
  'tray.console': 'Console',
  'fallback.aria': 'Loading {label} panel',
  'loading': 'Loading',
  'panel.error': 'Failed to load panel "{label}"',
  'panel.retry': 'Retry',
  'home.title': 'General · Persona: {persona} · Session: {session}',
  'home.expandSidebar': 'Expand sidebar',
  'home.general': 'General',
  'live2d.missingModel': 'No Live2D model found for this persona',
  'home.session': 'Session {session}',
  'sidebar.collapse': 'Collapse sidebar',
  'nav.settings': 'Settings',
  'nav.plugins': 'Plugins',
  'connection.disconnected': 'Connection error, refresh to retry',
  'connection.connecting': 'Reconnecting',
  'connection.recovered': 'Connected',
  'connection.reconnectAction': 'Connection error, click to reconnect now',
  'connection.restartAction': 'Connection lost, retrying, click to reconnect now',
} satisfies Record<keyof typeof zh, string>

registerMessages(NS, { zh, en })

export const t = bindMessages(NS)
