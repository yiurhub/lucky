import { bindMessages, registerMessages } from '@lucky/client-runtime/i18n.js'

export const NS = 'updateCard'

const zh = {
  'read': '读取中',
  'checking': '检查中',
  'available': '有新版本 v{version}',
  'downloading': '下载中 {percent}%',
  'verifying': '校验中',
  'ready': '已下载 v{version}',
  'installing': '正在安装',
  'errorCheck': '检查失败',
  'errorDownload': '下载失败',
  'errorInstall': '安装失败',
  'upToDate': '已是最新',
  'title': '更新',
  'card.hint': '每个版本同时包含匹配的 agent（当前默认 dsh）；下载与安装由你确认。',
  'channel.label': '更新通道',
  'channel.hint': 'nightly 包含预发布版本，stable 只跟随稳定版。',
  'channel.stable': '稳定版',
  'channel.nightly': '每夜版',
  'status.label': '状态',
  'status.hint': '检查、下载并安装 Lucky 及其匹配 agent 的新版本。',
  'action.download': '下载',
  'action.installRestart': '安装并重启',
  'action.retry': '重试',
  'action.check': '检查更新',
} as const

const en = {
  'read': 'Loading',
  'checking': 'Checking',
  'available': 'New version v{version} available',
  'downloading': 'Downloading {percent}%',
  'verifying': 'Verifying',
  'ready': 'Downloaded v{version}',
  'installing': 'Installing',
  'errorCheck': 'Check failed',
  'errorDownload': 'Download failed',
  'errorInstall': 'Install failed',
  'upToDate': 'Up to date',
  'title': 'Updates',
  'card.hint': 'Each release includes its matching agent (dsh today); downloads and installation are confirmed by you.',
  'channel.label': 'Update channel',
  'channel.hint': 'nightly includes pre-releases; stable only follows stable releases.',
  'channel.stable': 'Stable',
  'channel.nightly': 'Nightly',
  'status.label': 'Status',
  'status.hint': 'Check, download, and install a new Lucky release with its matching agent.',
  'action.download': 'Download',
  'action.installRestart': 'Install and restart',
  'action.retry': 'Retry',
  'action.check': 'Check for updates',
} satisfies Record<keyof typeof zh, string>

registerMessages(NS, { zh, en })

export const t = bindMessages(NS)
