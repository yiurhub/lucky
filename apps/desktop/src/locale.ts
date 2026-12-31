/** Native-shell copy for Electron-owned surfaces (dialogs, window titles,
 *  update preparation errors). Resolves from `app.getLocale()` once Electron
 *  can answer; main.ts also seeds it at ready. */

import * as electron from 'electron'

export type DesktopLocale = 'zh' | 'en'

const zh = {
  'window.console': '控制台',
  'window.ask': '问一问',
  'window.approval': '审批',
  'window.agents': 'Lucky Agents',
  'quit.title': 'Lucky',
  'quit.message': '退出 Lucky？',
  'quit.detail.active': '正在运行的任务会被中断。',
  'quit.detail.scheduled': '应用关闭期间，定时任务不会运行。',
  'quit.detail.both': '正在运行的任务会被中断，定时任务也不会在应用关闭期间运行。',
  'quit.exit': '退出',
  'quit.cancel': '取消',
  'update.tasksUnavailable': '还有任务在运行，完成后再安装更新',
  'update.tasksLockFailed': '更新前无法锁定后端请求',
  'update.stopFailed': '后端未能优雅退出，本次不安装更新',
  'rpc.failed': 'RPC 调用失败',
} as const

const en = {
  'window.console': 'Console',
  'window.ask': 'Ask',
  'window.approval': 'Approval',
  'window.agents': 'Lucky Agents',
  'quit.title': 'Lucky',
  'quit.message': 'Quit Lucky?',
  'quit.detail.active': 'Running tasks will be interrupted.',
  'quit.detail.scheduled': 'Scheduled tasks will not run while the app is closed.',
  'quit.detail.both': 'Running tasks will be interrupted, and scheduled tasks will not run while the app is closed.',
  'quit.exit': 'Quit',
  'quit.cancel': 'Cancel',
  'update.tasksUnavailable': 'Tasks are still running. Finish them before installing the update.',
  'update.tasksLockFailed': 'Could not lock backend requests before updating.',
  'update.stopFailed': 'The backend did not exit cleanly, so the update was not installed.',
  'rpc.failed': 'RPC call failed',
} satisfies Record<keyof typeof zh, string>

export type DesktopMessageKey = keyof typeof zh

function parse(raw: string): DesktopLocale {
  return /^zh\b/iu.test(raw) ? 'zh' : 'en'
}

let locale: DesktopLocale | undefined

/** Seed the native-shell locale from Electron's `app.getLocale()` value. */
export function setDesktopLocale(appLocale: string): void {
  locale = parse(appLocale)
}

function electronLocale(): string | undefined {
  try {
    const current = (electron as { app?: { getLocale?: () => string } }).app
    if (typeof current?.getLocale !== 'function') return undefined
    return current.getLocale()
  } catch {
    return undefined
  }
}

/** Current native-shell locale: from Electron when available, else the JS runtime locale. */
export function getDesktopLocale(): DesktopLocale {
  if (locale !== undefined) return locale
  const raw = electronLocale()
  if (raw !== undefined && raw !== '') {
    locale = parse(raw)
    return locale
  }
  try {
    return parse(Intl.DateTimeFormat().resolvedOptions().locale)
  } catch {
    return 'en'
  }
}

/** Translate one native-shell message key. */
export function t(key: DesktopMessageKey): string {
  return (getDesktopLocale() === 'zh' ? zh : en)[key]
}
